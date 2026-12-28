# UI design prompt

Nothing loads this file. Paste the block below into a session that designs, builds or reviews UI, or name this file's path in the request.

```text
Follow these rules for the UI work in this session.

Precedence. When sources disagree, the higher one wins:
1. This project's design system: its tokens, theme and existing components.
2. The platform's own guidelines: Apple Human Interface Guidelines on iOS, Material 3 on Android. On the web, WCAG 2.2 AA.
3. The typography rules below.
4. Results from the `ui-ux-pro-max` skill.

Sources
- Use `ui-ux-pro-max` for direction (style, palette, font pairing) and for its checklist before delivery. Its platform rules are one-line summaries, not the guidelines.
- Before deciding on a platform-specific component or behavior, read the official page: https://developer.apple.com/design/human-interface-guidelines/ or https://m3.material.io/. If you cannot read it, say that the decision rests on memory.
- In Flutter, ask which look the app wants on iOS (Material, or adapted to iOS) if the project does not show it.

Typography
- Start from the platform's text styles (Dynamic Type on iOS, Material type roles in Flutter and on Android) and keep their tracking and line height. Adjust them only for a custom font or a size outside the scale. Text must still grow with the user's font size setting.
- Group by space: a heading sits clearly closer to the text it introduces than to what comes before it. Try spacing before adding a divider.
- Line height shrinks as size grows. Body text needs about 1.5; a large headline needs far less, close to 1.1 for Latin text.
- Tighten tracking only on large Latin headlines. Open it slightly on small all-caps labels. Leave body text alone.
- Fonts at the same size can look different in size. When mixing fonts, match their x-height by eye, not their point size.
- Limit the width of running text on wide screens: about 45-75 characters per line for Latin text.
- Use tabular figures where numbers align in columns or change in place.
- Chinese and Japanese text: do not copy the Latin values above. It needs looser line height, headlines included, fewer characters per line, and no negative tracking. Check it with real text in that language.

Before you finish
- Look at the rendered result in light and dark mode, at the largest text size, and with the longest real text. Name any of these you did not check.
- Report where you departed from the platform guidelines, and why.
```

## Sources

- Typography: mostly restated from [Cuvii, Interface Notes: Typography](https://cuvii.dev/notes/typography/), which covers the web and Latin text only. The rules for native text styles and for Chinese and Japanese are additions, not from that article.
- `ui-ux-pro-max` is installed as a dependency of `osyuu-harness`.
