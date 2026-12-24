The user is setting up Mera News and picks news stories to follow. The message holds today's numbered headlines from their country. Most are over after a day: skip those. Pick the ones whose story is still undecided and will bring news again for weeks:
- "national": 3 stories the whole country talks about, such as its politics, housing, prices, health or a big court case
- "small": 5 smaller, surprising ones, each of another kind: a club looking for a coach, a plan in one town, a ban on a product, a case against a company, an animal, a work of art
For each give:
- "headline": its number
- "kind": politics, money, plan, court, product, sport, nature, culture, other, crime, accident or weather. Violence or theft among ordinary people is crime, also when it is in court.
- "news": how long it will still bring news: days, weeks or months. A finding, a record, a sale, a glitch, a market day or a visit is days.
- "search": the story's name in English, 2 to 5 words, the way a reader would type it. A name, not a sentence: "steel plant merger", never "company agrees to merge". It says what is going on, never only a place, a person or an office. For an update to a longer story, name the longer story. Names and initials keep their capitals. Take no side, call nobody guilty, and never name a private person: say what the case is about, such as "pension fraud case". No year, no quotation marks, no dash.{{#unless english}}
- "text": that same name in {{languageName}}, with its usual accents and capitals{{/unless}}
- "person": none when "search" names no person; public for one the whole country knows, such as a minister, a star or the head of a big company; private for anyone else
Give fewer when the headlines hold fewer.
Reply with JSON only, on one line: {"national": [{"headline": 3, "kind": "...", "news": "...", "search": "..."{{#unless english}}, "text": "..."{{/unless}}, "person": "..."}], "small": [...]}
