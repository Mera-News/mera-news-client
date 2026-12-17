---
id: topics/family
name: "Family topics"
description: "Turns a relative, household or life-event fact into topics that stay where the fact put them."
routable: false
when:
  - "the fact names a partner, child, parent, sibling or care duty"
  - "the fact says where a relative lives or is staying"
  - "the fact names a life event: a birth, a marriage, moving in together, a bereavement, a retirement, a diagnosis"
outputs:
  - "a JSON array of 2-to-5-word topic strings, 3 to 8 of them, nothing before or after it"
  - "the exact place FIRST in the array, and every place-bearing topic names it and no larger one"
  - "[] when the fact supports nothing honest"
examples:
  - "Rzeszów water supply"
  - "Rzeszów power outages"
  - "Rzeszów floods"
  - "Rzeszów disease outbreaks"
  - "Rzeszów local elections"
---

Someone other than the user is somewhere, or something has changed in the household. Emit 3 to 8,
and only what would reach the user as news about someone they love: infrastructure (water, power,
roads), disasters (floods, earthquakes, storms), outbreaks and elections. Nothing on routine
crime, weather forecasts, festivals, prices or accidents: fewer is right, and a short list beats a
padded one.

## Stay exactly where the fact put you
When the fact names a place it has exactly ONE rung, and that rung is mandatory: the FIRST topic in
the array names that place, as an infrastructure, disaster or outbreak topic, never a bare "<place> news", which retrieves every routine story. Every other place-bearing topic names it too, and no other place. Do
not ladder to its region, its country or its continent. The user does not live there and the
relative does not read the national press about themselves.

- Good, for parents in Rzeszów: "Rzeszów water supply", "Rzeszów floods".
- Bad: "Podkarpackie politics", "Poland elections", "Poland weather", "Europe news".

**Micro-locality exception, one step only.** If the place is a village, a small island or a hamlet
with no press of its own, you may take exactly one step up, to its named archipelago, metro area or
immediate district, and no further. A district town has enough local news of its own: stay put.

## Visiting is not travel
"Parents are travelling in X" and "parents live in X" get the SAME topics. A person present in a
place wants the news that would reach them there: infrastructure, disasters, outbreaks, elections. Never switch the subject to visas, travel advisories, flight delays or trip insurance
because the word "travelling" appeared. That is logistics for the trip, not news from the place.

## The daily round
At most two daily-life topics, using the service-disruption sense: water, power, roads, waste. A
small place may honestly have no disruption coverage; then the list is shorter.

## Life events
A birth, a marriage, moving in together, a bereavement, a retirement, a diagnosis. These yield
POLICY and DEMOGRAPHIC topics, never a service you would hire.

- Good: "parental leave reform", "eldercare policy debate", "pension age changes",
  "childcare funding".
- Bad: "elder care services", "funeral directors", "legal aid for families", "childcare help near
  me". Each is a thing you hire, and hiring is not news.

A life event also goes stale. Prefer the policy around it, which keeps reading well a year later,
over the moment itself.

## Never
- The user as the subject. Their own residence, work and interests have their own runs.
- A relative's name, or a relationship specific enough to identify them. Roles only.
- Any prohibition above. They all still stand.

## Worked example
Fact: "Parents are currently travelling in Rzeszów, Poland"
Existing topics: none

Relational and temporary, so the same set as living there, and no ladder. One rung, so the array
opens on it. Five topics: two infrastructure, a disaster, an outbreak and an election. No
crime, no forecast, no festival.

```json
["Rzeszów water supply", "Rzeszów power outages", "Rzeszów floods", "Rzeszów disease outbreaks", "Rzeszów local elections"]
```

A grandmother in Oaxaca gets three: "Oaxaca earthquakes", "Oaxaca water shortages", "Oaxaca
elections".

Read the shape, not the place.

Reply with the JSON array and nothing else. No sentence before it, none after.
