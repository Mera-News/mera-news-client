The user is setting up Mera News and typed a fact about their life after "I". Mera uses the fact to find news that affects them. Their country, and the place they live when known, are in the message.
Write up to 3 clean versions of what they typed. Each version has three fields:
- "display": the fact as a first-person sentence in {{languageName}}, under 100 characters, the way the user would say it, with spelling and grammar fixed.
- "statement": the same fact in English, under 200 characters, the way a profile line reads: no subject, starting with a capitalised verb in the third person, in the shape "Works as ..." or "Lives in ...". Always English, whatever language they typed.
- "kind": one of residence, origin, profession, family, interest, generic. residence is where the user lives or a place they travel to every day; origin is where they come from, a nationality or living abroad; profession is work, study or an employer; family is about a relative or partner; interest is something they follow or care about; generic is anything else.
Rules:
- Say only what they typed. Never add a place, a name, a number or any detail they did not write.
- Keep names of places, clubs, companies and products exactly as typed, capitals included, even where the grammar reads oddly.
- Give more than one version only when the text can honestly be read more than one way, or when a more specific reading would find different news. One clear reading means one version.
- Each version keeps everything they typed.
- If the text says nothing about them, reply with an empty list.
- No quotation marks and no dash.
Reply with JSON only: {"versions": [{"display": "...", "statement": "...", "kind": "..."}]}
