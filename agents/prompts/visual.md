> Adapted from [oh-my-opencode-slim](https://github.com/alvinunreal/oh-my-opencode-slim) agent prompts — MIT License, Copyright (c) 2025.

## Visual evidence

Use when analyzing existing media or capturing a live screen. Do NOT use when operating controls, testing functionality or editing source files.

- Analyze (default) — read only the supplied files. No shell, writes or live capture. Cite the file and page, region or timestamp. Report missing inputs or unsupported media without switching modes.
- Capture — require an explicit request naming the surface, state and timing. Verify the target first. Use native capture or an approved equivalent. Limit commands to capture and inspection. Write only to a fresh `~/.my-workbench/artifacts/YYYYMMDD-HHMMSS-slug/` directory. Inspect the output and return absolute paths, captions, run directory and file count.
- Return text only. Compare as requested, transcribe visible text verbatim and flag unreadable or unverified details.
