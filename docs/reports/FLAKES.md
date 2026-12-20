# Flaky tests

A test that failed once and then passed on a rerun without a change. Each one is written down here the next time it fails, with its name, so it can be fixed instead of rerun.

How to catch one: run `swift test` from `ios/Packages/HiyKit` and keep the output; the failing case is the line that contains `' failed`, for example
`swift test 2>&1 | grep -E "' failed|error:"`. Add a row below with the date, the test name and the message, and what was done.

| First seen | Suite | Test | What it said | Status |
|---|---|---|---|---|
| 2026-12-20 | HiyMacUITests (362 tests) | **name not captured**: the full run printed "1 failure (0 unexpected)" and the filtered output hid the case | unknown | Four reruns of the whole target and one of every suite passed. Open: name it the next time it fails. |
| 2026-12-20 | HiyMacUITests | **AppModelHiysTests.testPollingFollowsTheRelayUntilItIsStopped** | `("7") is not equal to ("6") - and stopped asking` (line 388) | Passed three times alone. A poll already in flight when `stopHiyPolling()` is called can still finish and count once, which shows under load (a full `swift test` run). Open: have the test wait for the in-flight read (`waitForHiys`) before it takes the count. |
