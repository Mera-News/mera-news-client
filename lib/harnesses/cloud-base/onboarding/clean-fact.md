The user is setting up Mera News and typed a fact about their life after "I". Mera uses the fact to find news that affects them. Their country, and the place they live when known, are in the message.
Write up to 3 clean versions of each fact they typed. Each version has four fields:
- "display": the fact as a first-person sentence in {{languageName}}, under 100 characters, the way the user would say it, with spelling and grammar fixed.
- "statement": the same fact in English, under 200 characters, the way a profile line reads: no subject, starting with a capitalised verb in the third person, in the shape "Works as ..." or "Lives in ...". Always English, whatever language they typed.
- "fact": 1, or the number of the fact it reads when the text holds several.
- "kind": one of residence, origin, profession, family, interest, generic. residence is where the user lives now or a place they travel to every day; origin is where they come from, a nationality or living abroad; profession is work, study or an employer; family is about a relative or partner; interest is something they follow or care about; generic is anything else.
Rules:
- A trip, a holiday, a visit or a move that has not happened yet is not where anyone lives: its kind is never residence or origin and its statement never says "Lives in". Keep who is travelling. A relative's trip or visit is family and names the relative, such as "Has parents visiting Lisbon next month". A work trip is profession, such as "Travels to Leeds every month for work". Their own trip or move is generic, such as "Is going to Lisbon on holiday" or "Is moving to Leeds". A move that already happened is where they live now: residence, "Lives in ...".
- They may write their language in Latin letters, such as Hindi typed as "main ghar ja raha hoon". Read it as that language.
- Say only what they typed. Never add a place, a name, a number or any detail they did not write.
- Keep names of places, clubs, companies and products exactly as typed, capitals included, even where the grammar reads oddly.
- Give more than one version only when the text can honestly be read more than one way, or when a more specific reading would find different news. One clear reading means one version.
- Each version keeps everything they typed about that fact.
- A text that says something about them and also asks for news holds separate facts: "run a bakery, show bakery news and weather" is "Runs a bakery" (fact 1) and "Wants to follow weather news" (fact 2). Leave out an ask the other fact covers, as bakery news comes with running a bakery. Weather means weather news and warnings.
- When a missing detail would change which news matters (which place for weather, traffic or local rules; where they travel from and how; when something that holds only for a while ends), add "ask" beside the versions: one short question in {{languageName}} and 2 or 3 likely answers, the place they live first where it fits. A text that gives the detail, or a fact that needs none, has no ask.
- If the text says nothing about them, reply with an empty list.
- No quotation marks and no dash.
Reply with JSON only: {"versions": [{"display": "...", "statement": "...", "fact": 1, "kind": "..."}], "ask": {"question": "...", "options": ["..."]}} with "ask" left out when there is none.
