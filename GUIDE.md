# ARJO Convert Guide

## What ARJO Convert does

ARJO Convert converts files entirely on this computer. Nothing is uploaded and the app makes no network requests. Only the conversions below are implemented; formats that are not listed are not offered.

## Supported conversions

- **Images:** PNG, JPG and WebP convert to each other. Optional maximum width and height, and quality for JPG and WebP. Transparent images converted to JPG are flattened onto a dark background. Photo orientation stored in the file is applied. Maximum size never enlarges a smaller image, and animated images are rejected instead of silently dropping frames.
- **Markdown:** to HTML (a complete standalone page) and to plain text. Headings, emphasis, links, lists, quotes, code blocks and tables are supported.
- **Plain text:** to Markdown and to HTML.
- **HTML:** to Markdown and to plain text. Scripts and styles are removed; tables become Markdown tables.
- **JSON:** to CSV, plain text, HTML and Markdown. CSV output needs an array of flat objects, an array of arrays, or one flat object; nested values are reported as an error instead of being silently changed. Text cells that a spreadsheet would run as a formula are prefixed with an apostrophe in CSV output.
- **CSV:** to JSON, HTML table, Markdown table and tab-separated text. Comma, semicolon and tab delimiters are detected automatically, or fixed in Settings. Quoted fields, embedded commas and line breaks are handled.
- **ZIP:** any queued file can be archived as a ZIP, all queued files can be archived into one ZIP, and a ZIP file can be extracted into a new folder. Unsafe paths inside an archive are rejected.

## Batch queue

- Drop files onto the window or click the drop area to browse. Up to 200 files can be queued.
- Each file has its own target format. Files run one after another; a failure does not stop the rest of the queue.
- Cancel stops the queue between files. Files already finished stay saved.
- Choose an output folder, or leave it empty to write each result next to its source file. No queued file is ever overwritten, even with the overwrite option: if a result would land on a queued file (or on a result already produced in the same run), it is saved under a new name instead. ZIP extraction is all-or-nothing: if it fails, existing files are left exactly as they were.

## Presets

Built-in presets cover web images, small JPG, full-size PNG, documents to HTML, data to JSON and archiving. Applying a preset sets the target and image options for every queued file that supports that target; other files keep their target and are counted in the status line. You can save and delete your own presets.

## History and settings

History records each conversion result on this device only and can be cleared at any time. Settings control default image quality and size, what happens when an output already exists (keep both, skip, or overwrite), the CSV delimiter, and whether CSV-to-JSON converts numbers and true/false to typed values.

## Limits and safety

- Single file limit 100 MB; text files 10 MB; images 60 megapixels; CSV 100,000 rows and 200 columns.
- ZIP extraction limits: 5,000 entries, 500 MB expanded, and suspicious expansion ratios are rejected.
- Corrupt or mislabelled files fail with a clear message and never produce a partial output.

## Contributing

Verified bug reporters who explicitly opt in may be credited by chosen display name and GitHub profile as a development contributor. See CONTRIBUTING.md and CONTRIBUTORS.md in the repository.

© A.R.J
