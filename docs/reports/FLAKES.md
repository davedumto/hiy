# Flaky tests

A test that failed once and then passed on a rerun without a change. Each one is written down here the next time it fails, with its name, so it can be fixed instead of rerun.

How to catch one: run `swift test` from `ios/Packages/HiyKit` and keep the output; the failing case is the line that contains `' failed`, for example
`swift test 2>&1 | grep -E "' failed|error:"`. Add a row below with the date, the test name and the message, and what was done.

| First seen | Suite | Test | What it said | Status |
|---|---|---|---|---|
| 2026-12-20 | HiyMacUITests (362 tests) | **name not captured**: the full run printed "1 failure (0 unexpected)" and the filtered output hid the case | unknown | Four reruns of the whole target and one of every suite passed. Open: name it the next time it fails. |
