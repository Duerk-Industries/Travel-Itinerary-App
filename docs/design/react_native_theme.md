# React Native theme

The shared theme for web, iOS, and Android lives in
[`app/theme/theme.ts`](../../app/theme/theme.ts). See
the [theme and styling guide](../theme.md) for the current palette, shared
styles, semantic color pairs, and validation commands.

Use `useAppTheme()` from `app/theme/ThemeContext.tsx` in components so they
follow the app's selected appearance. Add presentation definitions to the
central theme rather than introducing a separate palette or local stylesheet.
