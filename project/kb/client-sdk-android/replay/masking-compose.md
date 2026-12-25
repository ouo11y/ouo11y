# Masking Compose

Found while building `sdk/android/sdk/.../compose/ComposeMasks.kt` on Compose UI 1.7.6 (2026-12-23).

- **Semantics alone are not enough.** `clearAndSetSemantics` hides a text from them while it is still drawn. The walk goes through the layout nodes and uses semantics for the text layout only.
- **Text line by line** comes from `GetTextLayoutResult`. For a text without a font size (`TextUnit.Unspecified`) Compose 1.7 returned lines at the wrong scale and left text uncovered: such a text is covered by its whole box.
- **A drawing cannot be told from content.** `Canvas` and `drawBehind` may hold a gradient or a signature. Running the app's draw code against a recording canvas to find out crashed natively, so it is never done: Material's own drawings are known by class name, the app's are covered unless it says `ouoDecoration()`.
- **Do not force a layout pass** to get fresh positions: it runs the app's layout inside its frame. Read again right after the draw and drop the frame if a mask moved. Moving screens therefore give few frames.
- **R8 renames what the walk knows by name.** Without the `create()` keep rule the whole screen was masked in a minified app. The rules are in `consumer-rules.pro`; a missing one hides too much, not too little.
- Tested on 1.7.6 with material3 1.3.1; compiles against 1.5.4. Popups below API 34 take another path to find their window.
