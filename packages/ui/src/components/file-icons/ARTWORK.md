# File icon artwork sources

The shared sprite retains original artwork colors. For file formats without a
canonical language/project icon, keep a recognizable file-type pictogram rather
than describing community artwork as official.

The sprite is the source of truth. Production Desktop builds keep mapped,
theme-dependent symbols inline and emit fixed-color symbols as local SVGs that
load when displayed. The Desktop catalog includes closed and expanded folder
variants from `choose.ts`; keep both variants in the sprite when adding mappings.

Upstream artwork embedded in `sprite.svg`:

- `Word`, `Excel`, `Powerpoint`, `Pdf`: Microsoft 365 file-type artwork
  (`docx.svg`, `xlsx.svg`, `pptx.svg`, `pdf.svg`) from the Microsoft Office CDN:
  https://res-1.cdn.office.net/files/fabric-cdn-prod_20230815.002/assets/item-types/48/
  The PDF artwork is Microsoft's PDF file-type mark, not the Adobe Acrobat app logo.

- `Typescript`: `ts-logo-128.svg` from the TypeScript branding asset archive at
  https://www.typescriptlang.org/branding/
- `Python`: `python-logo-only.svg` from the Python Software Foundation logos page at
  https://www.python.org/community/logos/
- `Go`: `Go-Logo_Blue.svg` from the Go branding announcement at
  https://go.dev/blog/go-brand

- `Html`: https://www.w3.org/html/logo/downloads/HTML5_Badge.svg
- `Css`: `css.square.svg` from https://github.com/CSS-Next/logo.css
- `Rust`: https://www.rust-lang.org/logos/rust-logo-blk.svg
- `Php`: https://www.php.net/images/logos/new-php-logo.svg
- `Svelte`: https://svelte.dev/svelte-logo.svg
- `Ruby`: https://www.ruby-lang.org/images/header-ruby-logo.svg
- `Vue`: https://vuejs.org/logo.svg
- `Kotlin`: https://kotlinlang.org/assets/images/favicon.svg
- `Swift`: square mark from https://www.swift.org/assets/images/swift.svg
- `Dart`: https://dart.dev/assets/img/logo/dart-192.svg

- `Java`: https://dev.java/assets/images/java-logo-vector.png
- `Lua`: https://www.lua.org/images/lua-logo.gif
- `Scala`: https://www.scala-lang.org/resources/img/scala-logo-red.png
- `Graphql`: symbol from https://graphql.org/brand/
- `Elixir`: https://elixir-lang.org/downloads/logos/elixir-light.svg
- `Julia`: https://julialang.org/assets/infra/logo.svg
- `R`: https://www.r-project.org/logo/Rlogo.svg
- `Sass`: https://sass-lang.com/assets/img/logos/logo.svg
- `Zig`: `zig-mark.svg` from https://github.com/ziglang/logo
- `Erlang`: https://www.erlang.org/assets/img/erlang-logo.svg
- `React` (JSX and TSX): https://react.dev/favicon-32x32.png

- `Cpp`: `cpp_logo.svg` from https://github.com/isocpp/logos
- `Haskell`: symbol from https://www.haskell.org/img/haskell-logo.svg
- `Less`: https://lesscss.org/public/img/logo.png
- `Csharp`: https://learn.microsoft.com/dotnet/media/logo_csharp.png
- `Powershell`: https://learn.microsoft.com/media/logos/logo-powershell-social.png

- `Markdown`: the original Markdown Mark from https://github.com/dcurtis/markdown-mark
- `Json`: https://www.json.org/img/json160.gif

JavaScript and C use a neutral source-code icon in the absence of a verified
canonical file mark. Generic document, table, database, and terminal symbols
identify a format or role rather than a specific vendor or project.

These marks identify file types, not product sponsorship. When updating the
sprite, retain the upstream artwork and check the corresponding brand guidelines.
