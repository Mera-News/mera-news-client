// The reader's place tabs: one settings row, `explore_browse_places`, on the in-memory DB.
import { getSetting, setSetting } from '@/lib/database/services/setting-service';
import {
    addBrowsePlace,
    explorePlaceId,
    getBrowsePlaces,
    isCountryItself,
    isRegion,
    regionOf,
    removeBrowsePlace,
    type ExplorePlace,
} from '@/lib/explore/browse-places';

const KEY = 'explore_browse_places';
const place = (countryCode: string, region: string | null, city: string, normalized = city.toLowerCase()): ExplorePlace => ({
    countryCode,
    region,
    city,
    normalized,
});
const DEVENTER = place('NL', 'Overijssel', 'Deventer');
const KOELN = place('DE', 'North Rhine-Westphalia', 'Köln', 'koeln');

it('makes a local id from the folded names', () => {
    expect(explorePlaceId(DEVENTER)).toBe('place:NL|overijssel|deventer');
    expect(explorePlaceId(place('SG', null, 'Singapore'))).toBe('place:SG||singapore');
    expect(explorePlaceId(place('NL', 'North Brabant', "'s-Hertogenbosch"))).toBe('place:NL|north brabant|s hertogenbosch');
});

it('adds, keeps the order, takes the same place once, and removes by id', async () => {
    expect(await getBrowsePlaces()).toEqual([]);
    await addBrowsePlace(KOELN);
    await addBrowsePlace(DEVENTER);
    expect(await addBrowsePlace({ ...KOELN, countryCode: 'de' })).toEqual([KOELN, DEVENTER]);
    expect(await getBrowsePlaces()).toEqual([KOELN, DEVENTER]);
    expect(await removeBrowsePlace(explorePlaceId(KOELN))).toEqual([DEVENTER]);
    expect(JSON.parse((await getSetting(KEY))!)).toEqual([DEVENTER]);
});

it('keeps a region beside its towns, with an id of its own', async () => {
    const region = regionOf(DEVENTER)!;
    expect(region).toEqual({ countryCode: 'NL', region: 'Overijssel', city: '', normalized: '' });
    expect([region, DEVENTER].map(isRegion)).toEqual([true, false]);
    expect(explorePlaceId(region)).toBe('place:NL|overijssel|');
    expect(regionOf({ ...DEVENTER, region: null })).toBeNull();
    await addBrowsePlace(region);
    await addBrowsePlace(DEVENTER);
    expect(await getBrowsePlaces()).toEqual([region, DEVENTER]);
    expect(await removeBrowsePlace(explorePlaceId(region))).toEqual([DEVENTER]);
});

it.each(['not json{{{', '{"a":1}', 'null'])('reads a broken row (%s) as no places', async (raw) => {
    await setSetting(KEY, raw);
    expect(await getBrowsePlaces()).toEqual([]);
});

it('drops an entry without country, city or normalized', async () => {
    await setSetting(
        KEY,
        JSON.stringify([null, 'x', { ...DEVENTER, countryCode: '' }, { ...DEVENTER, city: 1 }, { ...DEVENTER, normalized: ' ' }, { ...DEVENTER, region: '', city: '', normalized: '' }, KOELN, KOELN]),
    );
    expect(await getBrowsePlaces()).toEqual([KOELN]);
});

it('knows a town that is its own country', () => {
    expect(isCountryItself(place('LU', 'Luxembourg', 'Luxembourg'))).toBe(true);
    expect(isCountryItself(place('SG', null, 'Singapore'))).toBe(true);
    expect(isCountryItself(place('NL', 'Utrecht', 'Utrecht'))).toBe(false);
    expect(isCountryItself(place('MX', 'Mexico City', 'Mexico City'))).toBe(false);
});
