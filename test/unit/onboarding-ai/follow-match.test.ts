// Typed words against the headlines on the phone, and what makes a headline show a story.
import { aboutTyped, goesOn, headlineShows, namesFromPool, narrowPool, sameFollow, sharedWords } from '@/lib/onboarding-ai/follow-match';

const pool = (...titles: (string | [string, string])[]) => titles.map((t) => (typeof t === 'string' ? { title: t, en: t } : { title: t[0], en: t[1] }));

describe('namesFromPool', () => {
  it.each([
    ['a name, with the rest of it', 'glastonb', pool('Supermoon over Glastonbury Tor tonight'), ['Glastonbury Tor']],
    ['whatever the accents', 'pokemon l', pool('A record for Pokémon Legends cards'), ['Pokémon Legends']],
    ["the reader's language first", 'oekra', pool(['Bestand in Oekraïne houdt stand', 'Truce in Ukraine holds']), ['Oekraïne']],
    ['the English title when only that holds it', 'ukrai', pool(['Bestand in Oekraïne houdt stand', 'Truce in Ukraine holds']), ['Ukraine']],
    ['a longer plain word', 'vuurw', pool('Politie vreest vuurwerkverbod'), ['vuurwerkverbod']],
    ['nothing from a short start of plain words', 'form', pool('Former minister jailed', 'Party: Former minister jailed', 'He formally resigned'), []],
    ['a short start of a name', 'trum', pool('Judge backs Trump', 'Trump signs law'), ['Trump']],
    ['nothing when typed in full', 'swift', pool('Fans greet Taylor Swift', 'St James Swifts win'), []],
    ['the same name once, the most used first', 'ukra', pool('Truce in Ukraine ends', 'Talks on Ukraine resume soon', 'How Ukrainian troops use robots'), ['Ukraine']],
    ['no tail in a headline all in capitals', 'delhi', pool('Shots Fired In Delhi Near Jama Masjid'), []],
    ['a word in a script without capitals', 'पाकिस्त', pool('दिल्ली में पाकिस्तानी परिवार गिरफ्तार'), ['पाकिस्तानी']],
    ['nothing inside a word', 'tonbury', pool('Supermoon over Glastonbury Tor'), []],
    ['nothing for a word every headline has', 'the', pool('Off to the Maldives'), []],
    ['nothing below three letters', 'gl', pool('Supermoon over Glastonbury Tor'), []],
  ])('gives %s', (_, typed, headlines, names) => expect(namesFromPool(typed, headlines).map((n) => n.label)).toEqual(names));

  it.each([
    ['its English name', 'trum', pool(['Rechter steunt Trump opnieuw', 'Judge backs Trump again']), [{ label: 'Trump', search: 'Trump' }]],
    ['the name as written, never a whole headline, when English spells it differently', 'oekra', pool(['Bestand in Oekraïne houdt stand', 'Truce in Ukraine holds']), [{ label: 'Oekraïne', search: 'Oekraïne' }]],
    ['the English spelling once a headline has it', 'pokem', pool(['Pokémon-kaarten gestolen', 'Cards stolen'], ['Pokémon-kaarten duurder', 'Pokemon cards dearer']), [{ label: 'Pokémon-kaarten', search: 'Pokemon' }]],
    ['no year', 'eurovis', pool('Vienna hosts Eurovision 2027 final'), [{ label: 'Eurovision 2027', search: 'Eurovision' }]],
  ])('searches for %s', (_, typed, headlines, names) => expect(namesFromPool(typed, headlines)).toEqual(names));
});

it('narrows the pool to the headlines holding a typed word, most words first, in either language', () => {
  const all = pool('Rents rise', ['Huren stijgen', 'Rents climb'], 'Rail strike ends', 'Rents and rail fares rise');
  expect(narrowPool('rail rent', all, 10).map((h) => h.title)).toEqual(['Rents and rail fares rise', 'Rents rise', 'Huren stijgen', 'Rail strike ends']);
  expect(narrowPool('rail rent', all, 1)).toHaveLength(1);
  expect(narrowPool('円安', pool(['急速な円安が進む', 'Yen slides']), 5)).toHaveLength(1);
});

describe('headlineShows', () => {
  it.each([
    ['Glastonbury Tor', 'Supermoon over Glastonbury Tor', true],
    ['rent caps Netherlands', 'Judges cap rents again', true],
    ['EU budget', 'Leaders split over EU budget', true],
    ['GPT-6 release', 'OpenAI delays GPT-6 release', true],
    ['Pokémon cards', 'Pokemon card theft in Osaka', true],
    ['Feyenoord', 'Feyenoord names a coach', true],
    ['Netherlands', 'Netherlands beat Spain', true],
    ['US tariffs', 'U.S. tariffs on steel double', true],
    ['U.S. tariffs', 'US tariffs on steel double', true],
    ['UK visa rule', 'New U.K. visa rules start', true],
    ['wage rate', 'Wages and rates climb', true],
    ['vote rules', 'Rule change before the vote', true],
    // One shared word is not the story.
    ['Glastonbury Tickets', 'Supermoon over Glastonbury Tor', false],
    ['Glastonbury Festival', 'Film festival opens in Venice', false],
    ['Glastonbury Tickets', 'Rents rise again', false],
    ['Netherlands rail strike', 'Netherlands beat Spain', false],
    ['war in Sudan', 'Prices in Spain', false],
  ])('%s by "%s": %s', (search, headline, shown) => expect(headlineShows(search, headline, 'Netherlands')).toBe(shown));

  it.each([
    // The typed words alone show nothing about the rest of the name.
    ['junior doctors', 'junior doctors pay', 'Junior doctors sing carols', false],
    ['junior doctors', 'junior doctors carols', 'Junior doctors sing carols', true],
    ['glastonbury fest', 'Glastonbury Festival', 'Film festival opens in Venice', false],
    // The rest of the name typed is no more than what was typed, on either side of it.
    ['taylor', 'Taylor Swift Tickets', 'Taylor Swift gets engaged', false],
    ['swift', 'Taylor Swift Tickets', 'Fans greet Taylor Swift outside a hotel', false],
    ['taylor', 'Taylor Swift', 'Taylor Swift gets engaged', true],
    ['taylor', 'Taylor Swift engagement', 'Taylor Swift gets an engagement ring', true],
    ['glastonbury t', 'Glastonbury Tor', 'Supermoon over Glastonbury Tor', true],
  ])('typed "%s", %s by "%s": %s', (typed, search, headline, shown) => expect(headlineShows(search, headline, 'Netherlands', typed)).toBe(shown));
});

it.each([
  ['Rahul Gandhi return', 'Gandhi return date', true],
  ['Rahul Gandhi coal mine', 'Rahul Gandhi reservation', false],
])('%s and %s as one story: %s', (a, b, same) => expect(sameFollow(a, b, ['Rahul Gandhi'])).toBe(same));

describe('aboutTyped', () => {
  it.each([
    ['glastonb', [], 'Supermoon over Glastonbury Tor', 'Glastonbury Tor', true],
    ['glastonb', ['Wimbledon'], 'Supermoon over Glastonbury Tor', 'Glastonbury Tor', true],
    ['asiel', ['asylum'], 'Village split over asylum centre', 'asylum centre', true],
    // The headline has to say some of it: a search says whatever Mera puts there.
    ['epst', ['Jeffrey Epstein'], 'New Epstein files row', 'Jeffrey Epstein files', true],
    ['gaza', ['Gaza', 'Gaza war'], 'Russia attacks Kyiv after truce', 'Russia attacks Gaza Kyiv', false],
    ['verenigde staten', ['United States', 'US'], 'Fine for using a phone holder', 'phone holder fine', false],
    ['stikst', ['nitrogen', 'nitrogen crisis'], 'Health premiums rise', 'health premiums nitrogen', false],
    ['form', ['form'], 'Former minister jailed', 'minister jailed', false],
    ['junior doc', ['junior doctors'], 'Vinicius Junior to Arsenal', 'Vinicius Junior', false],
    ['liver', ['liver transplant'], 'Dad thanks heart transplant team', 'heart transplant', false],
  ])('typed %s, taken as %j, "%s" for %s: %s', (typed, meant, headline, search, about) =>
    expect(aboutTyped(typed, meant, { title: headline, en: headline }, search)).toBe(about));
});

it.each([
  ['epstein files', 'Epstein files', false],
  ['epstein files', 'Epstein files release', true],
  ['taylor swift', 'Taylor Swift tour dates', false],
  ['ajax', 'Ajax ticket prices', false],
  ['ajax', 'Netherlands Ajax', false],
])('typed %s, a story Mera knows called %s goes on: %s', (typed, search, on) => expect(goesOn(typed, search, search, 'Netherlands')).toBe(on));

it.each([
  [['Jeffrey Epstein documents', 'Epstein files', 'Epstein archive'], ['epstein']],
  [['housing shortage', 'housing crisis', 'homelessness'], ['housing']],
  [['asylum seekers', 'refugees', 'migrants'], []],
])('%j share %j', (names, shared) => expect(sharedWords(names)).toEqual(shared));
