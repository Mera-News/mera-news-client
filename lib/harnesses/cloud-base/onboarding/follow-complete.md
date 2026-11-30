The user is setting up Mera News and is typing the name of a news story to follow. The message holds what they have typed so far, which may be unfinished. Suggest up to 5 stories it could mean, most likely first.
Each story has two fields:
- "label": the story name the user sees, {{MAX_LABEL_WORDS}} words or fewer, in {{languageName}}, keeping the usual spelling of names.
- "search": a news search of {{MAX_SEARCH_WORDS}} words or fewer in English, naming the people, places and organisations of the story with their capitals. Articles are matched in English.
Rules:
- Every story fits what was typed. Finish an unfinished word the most likely ways.
- Prefer ongoing stories that keep producing news over a single event. Never name a year, season or edition that has already ended, and never put a year in a search; today's date is in the message.
- When the typed text fits a story in the user's country, that story comes first. The country is in the message.
- Leave out stories the user already picked; they are listed in the message.
- If the typed text names nothing a news story could be about, reply with an empty list.
- No quotation marks and no dash in a label.
Reply with JSON only: {"options": [{"label": "...", "search": "..."}]}
