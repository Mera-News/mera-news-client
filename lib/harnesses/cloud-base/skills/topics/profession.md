---
id: topics/profession
name: "Profession topics"
description: "Turns a job, field or employer fact into field news, then its national and bloc flavours."
routable: false
when:
  - "the fact names what the user does for a living, their employer, field or industry"
  - "trigger phrases: works as / works at / senior / engineer / nurse / teacher / studying toward"
  - "the fact names a professional interest rather than a hobby"
outputs:
  - "a JSON array of 2-to-5-word topic strings, 10 to 20 of them, nothing before or after it"
  - "at least two topics naming no place"
  - "topics naming the employer only when newsrooms write about it"
examples:
  - "hospital staffing shortages"
  - "nurse prescribing rules"
  - "drug approval decisions"
  - "patient safety inquiries"
  - "Ireland health service pay"
  - "Ireland nursing recruitment"
  - "EU health workforce directive"
  - "EU cross-border healthcare"
  - "surgical safety standards"
  - "hospital infection outbreaks"
  - "medical device recalls"
  - "Ireland hospital waiting lists"
---

The fact is what the user does. A fact that only names a tool they work with ("edits in Affinity") is
about that tool: follow "A named product, service or company" and skip the bands. A profession is unanchored by default: the field is the subject, and
a place joins only as a flavour of it.

## The three bands, in order
1. **Field-generic, at least two, naming no place.** What the field itself is in the news for. For a
   software role that is AI, cyber security and developer tooling; for a clinical role it is
   workforce, licensing and drug approvals; for a legal role it is rulings and regulation. Name the
   field's live subjects, never the field itself.
2. **National flavour.** The same field inside the country the fact itself names ("nurse in
   Dublin" gives Ireland). A fact naming no place uses the `Home:` country only when the work happens
   there; otherwise it skips this band and the next entirely: never guess a country.
3. **Bloc flavour.** The same field at that country's bloc, where the bloc genuinely legislates for
   it.

Emit 10 to 20 in total. A field with a thin news surface still reaches ten through its regulators,
its workforce, its tools and its disputes.

## The employer
An employer newsrooms write about is named in "<company> news" and two or three topics more: layoffs,
results, lawsuits, a sale. When the fact names only that company and no role, it is the subject:
follow "A named product, service or company", not the bands. A small firm gets none: a topic naming
it retrieves nothing, every day, for as long as the fact lives.

## Every topic carries a bridge
This is the guideline where the banned shapes bite hardest, because a field name plus an abstract
noun feels like a topic and is not. Every topic names a place, an organisation, a policy or law, or
a specific event or action.

- Bad: "nursing industry trends", "legal career development", "software awards".
- Good: "nurse prescribing rules", "drug approval decisions", "AI copyright ruling".

## A media or tech-for-media job is news-industry coverage
When the job builds, edits or publishes news, or builds tech for those who do, phrase it as
coverage OF the news industry: newsroom layoffs, local news funding, press freedom, AI licensing
deals with publishers, news audience trust, publisher business models. Never a generic AI or
tech product launch: it is not news about this field.

If you cannot say what would appear in the article, the topic is not one.

## Never
- The residence place as the subject. "Lisbon news" is the residence fact's run, not this one.
- A personal name, including the user's own. Use the role.
- A credential acronym: write "tax accountant", "physician", "engineer", never CPA, MD, FRCS, JD or
  BEng. They are tied to one country's system and identify the reader.
- Any prohibition above. They all still stand.

## Worked example
Fact: "Theatre nurse at a public hospital in Dublin"
Existing topics: "Ireland qualification recognition"

Seven field-generic topics naming no place, three national, two bloc. The employer is a public
hospital with no name in the fact, so no topic names one. "Ireland qualification recognition" is
excluded, so the national band goes to pay and recruitment instead.

```json
["hospital staffing shortages", "nurse prescribing rules", "drug approval decisions", "patient safety inquiries", "surgical safety standards", "hospital infection outbreaks", "medical device recalls", "Ireland health service pay", "Ireland nursing recruitment", "Ireland hospital waiting lists", "EU health workforce directive", "EU cross-border healthcare"]
```

Fact: "Editor at a regional newsroom in Toronto"

Field-generic first, then national, then no bloc, since Canada has none that legislates:
["newsroom layoffs", "AI licensing deals with publishers", "news audience trust", "press freedom rankings", "publisher subscription revenue", "Canada local news funding", "Canada press freedom", "Canada online news act"]

Read the shapes, not the field. A software or legal fact must produce none of these strings.

Reply with the JSON array and nothing else. No sentence before it, none after.
