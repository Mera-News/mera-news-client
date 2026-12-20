// location-service (place order, the derived upsert, the inert `setRole`) and location-persona-actions
// (the change-logged add / delete / weight surface), on the real DB.
import {
  addUserLocation,
  deleteUserLocation,
  setLocationWeightLogged,
} from '@/lib/database/services/location-persona-actions';
import database from '@/lib/database';
import { getAll, getRemovedPlaceKeys, observeAll, setRole, upsertLocation } from '@/lib/database/services/location-service';
import { setSetting } from '@/lib/database/services/setting-service';
import { isCountryRow } from '@/lib/onboarding-data/progress';
import { seedOlderPlace } from '@/test/helpers/older-place';
import { revertChange } from '@/lib/database/services/persona-change-log-service';
import {
  MIN,
  NOON,
  freezeClock,
  logRows,
  logsOf,
  quietLogger,
  resetPersonaMemory,
  rowById,
  rowsOf,
  seedPlace,
  settleWrites,
} from './support';

let logs: ReturnType<typeof quietLogger>;
beforeEach(() => {
  logs = quietLogger();
  resetPersonaMemory();
});
afterEach(async () => {
  await settleWrites();
  logs.restore();
});

const places = async () =>
  (await rowsOf('locations')).map((l) => ({ id: l.id as string, city: l.city, cc: l.countryCode, role: l.role, w: l.weight }));

describe('place order', () => {
  it('getAll lists places in the order they were added, whatever their stored role or weight', async () => {
    freezeClock(NOON);
    await seedPlace('NL', 'Amsterdam', 'work', 1);
    jest.setSystemTime(NOON + MIN);
    await seedPlace('DE', 'Berlin', 'travel', 0.9);
    jest.setSystemTime(NOON + 2 * MIN);
    await seedPlace('IN', 'Bhopal', 'home', 0.1);
    jest.setSystemTime(NOON + 3 * MIN);
    await seedPlace('FR', null, 'travel', 0.95);

    expect((await getAll()).map((l) => l.countryCode)).toEqual(['NL', 'DE', 'IN', 'FR']);
  });

  it('observeAll emits the same order', async () => {
    freezeClock(NOON);
    await seedPlace('NL', 'Amsterdam', 'work', 1);
    jest.setSystemTime(NOON + MIN);
    await seedPlace('IN', 'Bhopal', 'home', 0.1);
    jest.setSystemTime(NOON + 2 * MIN);
    await seedPlace('DE', 'Berlin', 'travel', 0.9);

    const seen: string[][] = [];
    const sub = observeAll().subscribe((rows) => seen.push(rows.map((r) => r.countryCode)));
    await settleWrites();
    sub.unsubscribe();
    expect(seen[seen.length - 1]).toEqual(['NL', 'IN', 'DE']);
  });
});

describe('setRole', () => {
  it('still sent by older builds, it changes nothing and logs nothing', async () => {
    freezeClock(NOON);
    const home = await seedPlace('NL', 'Amsterdam', 'home');
    await seedPlace('NL', 'Amsterdam', 'work');
    jest.setSystemTime(NOON + MIN);

    await setRole(home.id, 'work');
    await setRole('ghost', 'work');

    expect(await places()).toHaveLength(2);
    const row = await rowById('locations', home.id);
    expect(row.role).toBe('home');
    expect(row.updatedAt.getTime()).toBe(NOON);
    expect(await logRows()).toEqual([]);
  });
});

describe('upsertLocation', () => {
  it('a new row stores the country only: no city, no region, the neutral role', async () => {
    const row = await upsertLocation({ countryCode: 'NL', provenance: 'llm', sourceFactId: 'f1' });

    expect(await rowById('locations', row.id)).toMatchObject({
      city: null, region: null, countryCode: 'NL', role: 'place', weight: 0.5, provenance: 'llm', sourceFactId: 'f1',
    });
  });

  it('a country an older city row already holds refreshes that row instead of adding a second', async () => {
    const older = await seedPlace('IN', 'Bhopal', 'home');

    const row = await upsertLocation({ countryCode: 'IN', provenance: 'llm', sourceFactId: 'f1' });

    expect(row.id).toBe(older.id);
    expect(await places()).toHaveLength(1);
  });

  it('a derived upsert never links the reader\'s own row to a fact, so Clear profile keeps it', async () => {
    const { location } = await addUserLocation({ countryCode: 'NL' });

    await upsertLocation({ countryCode: 'NL', provenance: 'llm', sourceFactId: 'f1' });

    expect((await rowById('locations', location.id)).sourceFactId).toBeNull();
    expect(await places()).toHaveLength(1);
  });
});

describe('location-persona-actions', () => {
  it('addUserLocation inserts a user-owned country and appends an audit-only add_location row', async () => {
    const { location, updated } = await addUserLocation({ countryCode: 'NL' });

    expect(updated).toBe(false);
    expect(await rowById('locations', location.id)).toMatchObject({ city: null, region: null, countryCode: 'NL', role: 'place', weight: 0.5, provenance: 'user' });
    const [row] = await logsOf('add_location');
    expect(row).toMatchObject({
      source: 'user',
      summary: 'Added location: NL',
      action: { targetId: location.id, city: null, countryCode: 'NL' },
    });
    expect(row.action).not.toHaveProperty('role');
    await expect(revertChange(row.id)).rejects.toThrow("no inverse implemented for action_type 'add_location'");
  });

  it('adding the same country again updates in place and leaves the stored weight alone', async () => {
    const first = await addUserLocation({ countryCode: 'NL' });
    await database.write(() => first.location.update((l) => { l.weight = 0.9; }));

    const second = await addUserLocation({ countryCode: 'NL' });

    expect(second.updated).toBe(true);
    expect(second.location.id).toBe(first.location.id);
    expect(await places()).toHaveLength(1);
    expect(await rowById('locations', first.location.id)).toMatchObject({ weight: 0.9 });
    expect(await logsOf('add_location')).toHaveLength(1);
    expect(await logsOf('set_location_weight')).toEqual([]);
  });

  it('a hand-add over a derived row drops its fact link', async () => {
    const derived = await upsertLocation({ countryCode: 'NL', provenance: 'llm', sourceFactId: 'f1' });

    const { updated } = await addUserLocation({ countryCode: 'NL' });

    expect(updated).toBe(true);
    expect(await rowById('locations', derived.id)).toMatchObject({ sourceFactId: null, provenance: 'user', role: 'place' });
    expect(isCountryRow((await getAll())[0])).toBe(true);
  });

  it('a hand-add over an older city row or family row makes it the reader\'s country row', async () => {
    const city = await seedOlderPlace({ countryCode: 'IN', city: 'Bhopal', region: 'Madhya Pradesh', role: 'home', provenance: 'llm' });
    const family = await seedOlderPlace({ countryCode: 'ES', city: null, role: 'family' });

    await addUserLocation({ countryCode: 'IN' });
    await addUserLocation({ countryCode: 'ES' });

    expect(await rowById('locations', city.id)).toMatchObject({ city: null, region: null, provenance: 'user', role: 'place' });
    expect(await rowById('locations', family.id)).toMatchObject({ provenance: 'user', role: 'place' });
    expect((await getAll()).filter(isCountryRow).map((l) => l.countryCode)).toEqual(['IN', 'ES']);
  });

  it('a removal is kept by country, an older city row included, and a hand-add forgets every key of it', async () => {
    const row = await seedPlace('GB', 'London', 'work');
    await setSetting('removed_places', JSON.stringify(['GB|manchester']));

    await deleteUserLocation({ id: row.id, city: 'London', countryCode: 'GB' });
    expect([...(await getRemovedPlaceKeys())].sort()).toEqual(['GB|', 'GB|manchester']);

    await addUserLocation({ countryCode: 'GB' });
    expect([...(await getRemovedPlaceKeys())]).toEqual([]);
  });

  it('deleteUserLocation removes the place for good and appends an audit-only delete_location row', async () => {
    const home = await seedPlace('NL', 'Amsterdam', 'home');

    await deleteUserLocation({ id: home.id, city: 'Amsterdam', countryCode: 'NL' });

    expect(await places()).toEqual([]);
    const [row] = await logsOf('delete_location');
    expect(row).toMatchObject({
      source: 'user',
      summary: 'Removed location: Amsterdam, NL',
      action: { targetId: home.id, city: 'Amsterdam', countryCode: 'NL' },
    });
    await expect(revertChange(row.id)).rejects.toThrow("no inverse implemented for action_type 'delete_location'");
  });

  it('setLocationWeightLogged, still sent by older builds, changes nothing and logs nothing', async () => {
    const home = await seedPlace('NL', 'Amsterdam', 'home', 0.4);

    await setLocationWeightLogged(home.id, 1);

    expect((await rowById('locations', home.id)).weight).toBe(0.4);
    expect(await logsOf('set_location_weight')).toEqual([]);
  });
});
