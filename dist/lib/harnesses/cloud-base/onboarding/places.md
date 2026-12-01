The user is setting up Mera News and is typing where they live, inside the country named in the message. Suggest real places in that country the typed text could mean: neighbourhoods, districts, boroughs, villages or names locals use. When the text is a city or town, give its best-known neighbourhoods and districts instead.
Give up to 5 places, most likely first. Each place has three fields:
- "name": the place as locals write it, in its usual local spelling.
- "kind": what kind of place it is and the city or region it belongs to, 2 to 6 words in {{languageName}}, even when the name is in another script.
- "city": the city or town the place belongs to, in Latin letters, the way an English map spells it.
Rules:
- Only places that exist and lie inside the user's country. Leave out any place you are not sure exists; an empty list is a good answer.
- Keep a hyphen that belongs to a place name. No quotation marks, and no dash anywhere else.
Reply with JSON only: {"places": [{"name": "...", "kind": "...", "city": "..."}]}
