---
name: tdd
description: Test-first changes. Use when an agent node builds a feature or fixes a bug.
---

Work in red-green steps:

1. Write one test for the next behaviour and run it. It must go **red** for the reason you expect.
2. Make the smallest change that turns it **green**. Run the whole suite.
3. Tidy the code with the suite green, then take the next behaviour.

For a bug, the first test reproduces it. Report each test you added in your output.
