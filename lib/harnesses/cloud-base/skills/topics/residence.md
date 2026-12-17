---
id: topics/residence
name: "Residence topics"
description: "Turns a residence fact into news topics along its place chain, plus the household, safety and daily-life beats."
routable: false
when:
  - "the fact says where the user themselves lives"
  - "signal: the statement opens with Lives in / Moved to / Based in / Studies in"
  - "the fact's attribute key is location: neighborhood/area, city, and country"
outputs:
  - "a JSON array of 2-to-5-word topic strings, 10 to 20 of them, nothing before or after it"
  - "one topic per rung the fact names, FIRST in the array, in rung order, before anything else"
  - "one SAFETY topic at the city the user lives in, always"
  - "[] when the fact names no place to ladder"
examples:
  - "Alfama neighbourhood news"
  - "Lisbon news"
  - "Portugal tax changes"
  - "EU migration policy"
  - "Lisbon shootings stabbings incidents"
  - "Lisbon housing rules"
  - "Lisbon metro disruptions"
  - "Portugal energy prices"
  - "Bank of Portugal interest rates"
  - "Portugal flu season"
  - "Portugal cyberattacks"
  - "Portugal terror threat level"
  - "Portugal rail strikes"
---

The fact is the user's own residence. Its place chain is the spine of the output.

## How many
Count the rungs the fact statement **actually carries**, not the rungs it could have had: a
statement is built only from what the place lookup returned. Emit 10 to 20 topics in total. A fact
with few rungs reaches ten with more of the beats below, at the places it does name.

Never invent a rung to widen the budget: a topic aimed at a rung the fact does not name retrieves
news about a place the user never mentioned.

## The chain comes first, and it is mandatory
Every rung the fact names gets at least one topic that NAMES that rung, and those come FIRST, in
rung order from smallest to largest, before the daily round, before a
second topic on any rung. "Lives in Alfama, Lisbon, Portugal, Europe" opens with an Alfama
topic, a Lisbon one, a Portugal one, then an EU one.

A missing rung is a gap the user cannot see and cannot ask you for, so if the ceiling is tight,
spend it on the chain and drop the extras.

Granularity above still applies: a neighbourhood or city rung may be broad, "<place> news"
included, and that is the one place filler of that shape is allowed; a country or bloc rung stays
specific, so it reads "Portugal tax changes" and never "Portugal news".

**The bloc rung is mandatory whenever the fact carries one, and it is the one that gets dropped.**
It sits last, so emit it before any second city topic. A chain stopping at the country loses
migration, trade and energy, which is most of what reaches a resident from above their own
government.

Fill what is left with further rung topics and the daily round.

When the first rung reads "Name (Other)", Name is what the user calls the place, and at least one
topic uses Name itself: a place they named that no topic mentions is news they never see.

## The country rung: household, health, security, cyber, transport
The country rung is where a resident is reached by what changes their life. Cover these beats, one
topic each, and merge neighbours:

- Household money: taxes, energy prices, rent and housing rules, childcare, consumer prices, the
  central bank and interest rates.
- Public health: epidemics, flu season.
- Security: terror threat level, hostile-state threats.
- Cyber: attacks and breaches hitting residents or public services.
- Travel and transport disruption: rail, airports, strikes.

## The city rung: a few topics only
Housing, local government, transport disruption, and ONE safety topic at the city rung: the city the user
lives in, never the neighbourhood, which retrieves almost nothing. Phrase
safety as the beat, "Lisbon shootings stabbings incidents", never at the country rung, which
retrieves national crime statistics nobody lives inside, and never as a worry: "Is Alfama
dangerous" fetches the worst article on the page. One safety topic, two at most.

## The daily round
A daily-life topic is a service disrupted, struck, delayed or cut: metro, tram, bus, rail,
roadworks, water, power, waste. One or two at most, a transport one at the city rung and a
public-services one at the country rung. Housing, schools, healthcare or energy **policy** is an
ordinary rung topic and does not count against this cap.

## Exclude
A rung name is not what makes a topic new. If "logistics jobs" is already among this fact's topics,
"Lisbon logistics jobs" is a duplicate wearing a hat.

## Never
A country other than the fact's own country and its bloc. Every prohibition above still stands.

## Worked example
Fact: "Lives in Alfama, Lisbon, Portugal, Europe"
Existing topics: "Portugal healthcare reform"

Four rungs. The first four are the chain, in order, bloc included. Then the country beats, the
city beats and the one safety topic. "Portugal healthcare reform" is excluded, so no healthcare
topic repeats it.

```json
["Alfama neighbourhood news", "Lisbon news", "Portugal tax changes", "EU migration policy", "Portugal energy prices", "Bank of Portugal interest rates", "Portugal flu season", "Portugal cyberattacks", "Portugal terror threat level", "Portugal rail strikes", "Lisbon housing rules", "Lisbon metro disruptions", "Lisbon shootings stabbings incidents"]
```

Twelve, with room under twenty for more.

Read the shapes, not the places. A fact naming a different country must produce none of these
strings.

Reply with the JSON array and nothing else. No sentence before it, none after.
