# BatchImageConverter MCP

A small stdio [Model Context Protocol](https://modelcontextprotocol.io/) server for **Withdata BatchImageConverter**. It lets MCP clients such as Claude Desktop, Cursor, VS Code and Codex run local batch image conversion, resizing and compression through the installed BatchImageConverter CLI.

> **Requires Withdata BatchImageConverter** (free trial or a purchased licence). This npm package contains only the MCP wrapper; the application itself is commercial software from [withdata.com/batch-image-converter](https://www.withdata.com/batch-image-converter/).

Official MCP Registry name: `io.github.withdataio/batchimageconverter-mcp` (`mcpName` in `package.json` must match `server.json`).

Listed on: [Glama MCP listing](https://glama.ai/mcp/servers/withdataio/batchimageconverter-mcp) · [Official MCP Registry](https://registry.modelcontextprotocol.io)

## Install

```bash
npx -y @withdata/batchimageconverter-mcp
```

Or install globally:

```bash
npm install -g @withdata/batchimageconverter-mcp
```

The wrapper needs Node.js 18 or newer. It finds the BatchImageConverter executable in this order:

1. `BATCHIMAGECONVERTER_BIN` environment variable (absolute path preferred)
2. `BatchImageConverterCmd` / `batchimageconverter` / `BatchImageConverter` on `PATH` (`.exe` variants on Windows)
3. Common install paths:
   - Windows: `Program Files\Withdata\BatchImageConverter\BatchImageConverter.exe` (and related locations)
   - Linux: `/opt/batchimageconverter/BatchImageConverterCmd`, `/usr/bin/batchimageconverter`
   - macOS: `/Applications/BatchImageConverter.app/Contents/MacOS/BatchImageConverter`

On Windows the installer ships the windowed `BatchImageConverter.exe`; the wrapper always passes `logfile=` and reads that file, so CLI output is available even without a console.

Set `BATCHIMAGECONVERTER_TIMEOUT` in milliseconds or `s`/`m`/`h` form (e.g. `30m`) to change the default 10-minute timeout.

## Configure an MCP client

### Claude Desktop / generic JSON

```json
{
  "mcpServers": {
    "batchimageconverter": {
      "command": "npx",
      "args": ["-y", "@withdata/batchimageconverter-mcp"],
      "env": {
        "BATCHIMAGECONVERTER_BIN": "C:\\Program Files\\Withdata\\BatchImageConverter\\BatchImageConverter.exe"
      }
    }
  }
}
```

If the app is on `PATH`, omit `env`.

### Cursor (`~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "batchimageconverter": {
      "command": "npx",
      "args": ["-y", "@withdata/batchimageconverter-mcp"]
    }
  }
}
```

### VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "batchimageconverter": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@withdata/batchimageconverter-mcp"]
    }
  }
}
```

### Other stdio MCP clients

Use the stdio command `npx -y @withdata/batchimageconverter-mcp`. If the BatchImageConverter executable is not on `PATH`, add `BATCHIMAGECONVERTER_BIN=/absolute/path/to/BatchImageConverterCmd` (or the Windows `.exe` path) to the server environment.

## MCP tools

| Tool | Description |
|---|---|
| `convert_images` | Batch **Change Format** in a folder: `from`, `to`, `format` (default `jpg`), optional `filter` (e.g. `*.jpg;*.png`) and `recursive`. Uses `BatchImageConverter convert`. |
| `resize_images` | Batch **Resize** via a temporary `.cit` task: `from`, `to`, `format`, `width` / `height`, `keep_aspect_ratio` (default true), `ratio_with` (`width` or `height`), optional `quality`, `filter`, `recursive`. |
| `compress_images` | Batch **Compress** via a temporary `.cit` task: `from`, `to`, `format` (default `webp`), `quality` for JPEG/WebP (default 80) or `colors` for PNG/GIF (default `256`), optional `filter`, `recursive`. |
| `run_task` | Run a saved `.cit` task with optional `set` key overrides (e.g. `{"Width":"800"}`) and `var` values. |
| `version` | Return the wrapper version and resolved BatchImageConverter executable path. |

Writable target formats: `bmp`, `bmp2`, `bmp3`, `gif`, `jpeg`, `jpg`, `pdf`, `png`, `png8`, `png00`, `png24`, `png32`, `png48`, `png64`, `tiff`, `webp`.

HEIC and camera RAW are **input** formats; they cannot be written. PDF input extracts embedded bitmaps; text/vector PDFs are not rasterised. See the [BatchImageConverter format matrix](https://www.withdata.com/batch-image-converter/help.html#formats).

### Example prompts

- "Convert every PNG in `D:\photos\in` to WebP in `D:\photos\out`, including subfolders."
- "Resize the JPGs in `C:\in` to 1200 px wide (keep aspect ratio) and save as JPG in `C:\out`."
- "Compress all images in `C:\in` to WebP quality 80 into `C:\out`."
- "Run my saved task `C:\tasks\shop.cit` with `Width=1600`."

## Safety and limits

- The wrapper does **not** use a shell; arguments are passed directly to the BatchImageConverter executable.
- `from` and `to` must be the same different folders; using the same folder is rejected to avoid overwriting source files.
- `convert_images` uses the CLI `convert` verb, which creates the output folder if missing.
- `resize_images` / `compress_images` write a temporary `.cit` task, create the output folder if needed, run it, and delete the temporary task. The app does not clear the output folder; use a dedicated folder.
- `run_task` does not modify or create your task file; the output folder must already exist (as required by BatchImageConverter task preflight).
- Each task runs **one action** (Change Format, Resize or Compress); to resize and compress the same batch, run resize first, then compress the output folder.
- Unregistered trials may be limited (e.g. number of files); exit code `1` means some files failed or a trial limit was reached. The wrapper returns the exit code and log and flags obvious trial-limit lines.
- Image processing happens locally; the wrapper makes no network calls.
- Use absolute paths for predictable results across MCP clients.

## Development

```bash
node --test
# integration test with a local BatchImageConverter build:
BATCHIMAGECONVERTER_BIN=/path/to/BatchImageConverterCmd node --test
```

## Licence

MIT for this MCP wrapper. Withdata BatchImageConverter is separately licensed commercial software.
