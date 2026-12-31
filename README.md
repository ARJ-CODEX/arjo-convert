# ARJO Convert

Offline file converter for Linux. ARJO Convert converts images, documents, data files and ZIP archives entirely on your computer — nothing is uploaded and the app makes no network requests.

![ARJO Convert icon](icon-192.png)

## Supported conversions

Only the conversions below are implemented. Formats that are not listed are not offered in the app.

| From | To |
| --- | --- |
| PNG | JPG, WebP, ZIP |
| JPG | PNG, WebP, ZIP |
| WebP | PNG, JPG, ZIP |
| Markdown | HTML, plain text, ZIP |
| Plain text | Markdown, HTML, ZIP |
| HTML | Markdown, plain text, ZIP |
| JSON | CSV, plain text, HTML, Markdown, ZIP |
| CSV | JSON, HTML, Markdown, plain text, ZIP |
| ZIP | Extract to a folder |

- Images: quality control for JPG and WebP, optional maximum width and height, stored photo orientation is applied, transparency is flattened onto a dark background for JPG. Maximum size never enlarges a smaller image, and animated images are rejected instead of silently dropping frames.
- Markdown and HTML: headings, emphasis, links, lists, quotes, code blocks and tables. Scripts and styles are stripped from HTML input.
- CSV: comma, semicolon and tab delimiters, automatic detection, quoted fields with embedded commas and line breaks.
- JSON to CSV accepts an array of flat objects, an array of arrays, or one flat object. Nested values produce a clear error instead of silent data loss. Text cells that a spreadsheet would run as a formula are prefixed with an apostrophe in CSV output.
- ZIP: archive one file, archive the whole queue into one ZIP, or extract a ZIP into a new folder. Unsafe archive paths and suspicious expansion ratios are rejected.

## Features

- Batch queue for up to 200 files, drag and drop or file picker, per-file target format, cancel between files.
- Built-in and custom presets.
- Conversion history stored locally, clearable at any time.
- Settings for image quality and size, existing-output behaviour (keep both, skip, overwrite), CSV delimiter and CSV-to-JSON typed values.
- No queued file is ever overwritten, even with the overwrite option; a result that would land on a queued file is saved under a new name. ZIP extraction is all-or-nothing.
- Corrupt or mislabelled files fail with a clear message and produce no partial output.

## Install

Download the Linux AppImage or Debian package from the releases page, then:

- AppImage: make it executable (`chmod +x ARJO-Convert-*.AppImage`) and run it.
- Debian/Ubuntu: `sudo apt install ./ARJO-Convert-*-linux-amd64.deb`

## Development

```sh
npm install
npm start
npm test
npm run dist:linux
```

See [GUIDE.md](GUIDE.md) for the full user guide. The same guide is available inside the app.

## Contributing

Verified bug reporters who explicitly opt in may be credited by chosen display name and GitHub profile as a development contributor. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CONTRIBUTORS.md](CONTRIBUTORS.md).

## License

Proprietary A.R.J License. See [LICENSE](LICENSE).

© A.R.J
