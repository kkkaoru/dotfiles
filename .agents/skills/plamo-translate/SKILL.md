---
name: plamo-translate
description: Translate Japanese/English text locally with PLaMo 3 Translate via native Pi Roam plugin tools.
---

# PLaMo Translate in Pi Roam

Pi Roam exposes the local PLaMo 3 Translate server through the native kkk4oru.pi-compat plugin's agent tools.

- Translate with kkk4oru__pi_compat__tools__plamo_translate: { "text": "こんにちは", "to": "en" } -> English; { "text": "Hello", "to": "ja" } -> Japanese (polite form).
- Check the local server with kkk4oru__pi_compat__tools__plamo_status.
- List Pi extension tools/commands with kkk4oru__pi_compat__tools__pi_extension_list.
- Call one with kkk4oru__pi_compat__tools__pi_extension_call { "name": "...", "args": {...} }.

Use it to translate Japanese user prompts to English before reasoning, and to render final English answers in Japanese when the user writes Japanese.
