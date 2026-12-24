# StudyBuddy Agent Notes

- Beatrice is the Electron UI in `beatrice/`.
- Backend tool routing lives in `components/agenticFunction.ts`.
- External search and utility tools live in `agentic_functions/informationSearchTools.ts`.
- Document summarization lives in `agentic_functions/schoolTools.ts` and uses `util/markitdown.ts`.
- Keep UI changes consistent with the existing dark glass theme and motion system.
- Prefer `apply_patch` for edits and `bunx tsc --noEmit -p beatrice/tsconfig.json` or `bunx tsc --noEmit -p tsconfig.json` for validation.
