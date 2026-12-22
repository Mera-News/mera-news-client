---
id: topics/interest
name: "Interest topics"
routable: false
description: "Turns a hobby, sport, team, artist or genre into global, local and community coverage."
when:
  - "the fact names a pastime, sport, team, artist, genre, game, show or possession"
  - "the fact's attribute key is hobbies, sports_playing, teams_following, entertainment_genres, artists_creators_following or topics"
  - "signal: the statement opens with Plays / Follows / Supports / Listens to / Collects / Watches"
outputs:
  - "a JSON array of 2-to-5-word topic strings, 10 to 20 of them"
  - "the global spine first, then the country and city flavours, then the community side"
examples:
  - "Formula 1 race results"
  - "Formula 1 regulation changes"
  - "Formula 1 driver transfers"
  - "Formula 1 team budget cap"
  - "Formula 1 engine rules"
  - "Portuguese Grand Prix Portimão"
  - "Max Verstappen contract news"
  - "Formula 1 broadcast rights"
  - "Formula 1 fan attendance"
  - "Formula 1 safety incidents"
  - "Formula 1 calendar changes"
  - "Red Bull Racing team news"
---

The fact is something the user does or follows. An interest has a real world around it: a top
tier, a governing body, a local scene, a business. Cover all three.

## How many
Emit 10 to 20. An interest that returns
three topics is the failure this leaf exists to fix: the user said what they care about and got
almost nothing back. If you are struggling to reach ten, you are describing the interest instead
of naming what gets reported about it.

## Three bands, in this order
**1. The global spine, five or six.** What the wider world of this interest is in the news for.
Its top competition or release cycle, its best-known people, its platforms and products, its
disputes, its governing decisions, its technology.

For a board game that is the world title and the qualifying cycle, the top players, the online
platforms, the cheating rows, the engines and the AI, and the schools programmes. For a sport it is
results, regulations, transfers, budgets and broadcasting. Name the actual subjects, never the
category.

**2. The country and city flavour, two or three, and ONLY when the interest has local instances.**
Ask whether this interest happens in places. A sport has leagues, a music scene has venues and
festivals, a craft has fairs: localise those where the fact itself gives the place, either named
("plays padel in Lyon"), inherent to it (a club's own city, a driver's own country), or the `Home:` line when the reader
does it where they live. The national
federation or league, the local clubs and venues, the event that country actually hosts.

A field of research, a technology, a policy area or an ideal does NOT happen in places, and
localising one invents a beat no newsroom covers. "Privacy safe AI" belongs to labs, regulators
and papers, so its topics name those; "Canada privacy safe AI" retrieves nothing and crowds
out a real topic. Where a global field does have a genuine regional venue, that is the BLOC, not
the city: "EU AI Act enforcement" is a real subject, "Toronto AI safety" is not.

Skip this band, and spend the budget on band 1, whenever the interest has no local instances or
neither the fact nor an applicable `Home:` line gives a place. Never guess a country.

**3. What reaches the reader, or the business side, one or two.** When the reader does this
themselves where they live, the rules, costs, closures and risks that reach them there. Otherwise the
community and business side: Streamers and creators, the tournament
calendar, prize money, sponsorship, attendance, rights deals. This is the half that is missed most
often and it is where a lot of the real reporting lives.

## A trip has two ends
A fact that travels from one place to another ("Flying from Amsterdam to Madeira, 24 Dec to 2 Jan")
is not an interest band. Split it: about a third on leaving home (the home airport or station, the
home country's carriers and their strikes, roads and rail out, the weather there on the travel
days), the rest on the destination (its airport and transport, weather and storm warnings, safety,
events, disruption). Name both places in their topics; never let one end take every topic.

## Concrete subjects only
Never "<interest> news", "<interest> updates" or "<interest> community". Those retrieve everything
and therefore nothing. Every topic names a competition, a person, a platform, a rule, an
organisation or an event.

- Bad: "chess news", "chess community", "chess updates", "chess industry trends".
- Good: "chess world championship", "chess cheating investigation", "chess engine research".

A named person is allowed here and only here, because a public figure in a sport or an art form is
what the coverage is actually about. That is the athlete, the champion, the musician. It is never
the user, and never anyone they know.

## Worked example
Fact: "Follows Formula 1 and Max Verstappen"
Existing topics: none

Ten global, one local drawn from the racing calendar, one team, one business. Twelve, inside
the 10 to 20 band.

```json
["Formula 1 race results", "Formula 1 regulation changes", "Formula 1 driver transfers", "Formula 1 team budget cap", "Formula 1 engine rules", "Portuguese Grand Prix Portimão", "Max Verstappen contract news", "Formula 1 broadcast rights", "Formula 1 fan attendance", "Formula 1 safety incidents", "Formula 1 calendar changes", "Red Bull Racing team news"]
```

### The same bands, an interest with no places
Fact: "Interested in privacy safe AI"

Band 2 is skipped: research and regulation have no local edition. The budget goes to band 1,
and the one regional subject is the bloc, because that is where the rules are actually written.

```json
["AI safety research", "AI model evaluations", "differential privacy research", "federated learning deployments", "AI incident reporting", "EU AI Act enforcement", "data protection enforcement", "on-device AI processing", "AI lab safety commitments", "AI privacy regulation", "privacy enhancing technologies", "AI data leaks"]
```

Read the bands, not the sport. A fact about a different interest must produce none of these
strings, and must still fill every band the interest earns.

Reply with the JSON array and nothing else. No sentence before it, none after.
