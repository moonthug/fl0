# Charts are drawn with ApexCharts

Each chart on the canvas was its own SVG or row of sized boxes, with its own scale, ticks, tooltip and resizing. Every new one meant writing those again.

## Decision

- **Charts are drawn with ApexCharts**: the Flows page's panel and table, and a Flow's Run history in the Editor.
- **A chart is `<Chart>` with options from a plain function** (`lib/flowCharts.ts`), so what it shows is tested without drawing it.
- **Only the bar, line, annotation and keyboard parts are imported, and they load with the first chart**, so the canvas doesn't wait for them.
- **Names stay HTML.** A list of bars keeps its names beside the chart, in rows as tall as its bars, so they can be links and Node chips.
- **One scale to a chart, but for the daily trend.** It holds Runs and their average cost in one plot, each on its own scale and drawn differently, bars and a line, so they aren't read against each other.

## Consequences

ApexCharts is not MIT. Under its licence (8.10.2):

- It is free for people and organisations under $2M a year, parent and affiliates included. At or over that, each developer using it needs a paid licence.
- Shipping it inside a product needs its OEM licence, unless the project is under an OSI-approved licence, free, and maintained by individuals or an organisation under $2M. **fl0's repo has no licence file, so it doesn't meet that yet.**

Its paid features aren't used, so no key is needed and no chart shows a watermark.

## Considered Options

- **Recharts (MIT)** and **Apache ECharts (Apache-2.0).** Either is free of these conditions, and is where to go if they can't be met. Only `lib/apex.ts`, `lib/flowCharts.ts` and `Chart.tsx` know the library.
- **Keep drawing our own.** Rejected: see above.
