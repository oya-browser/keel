# Where the café's artwork comes from

Everything here may be shipped with the app. Nothing is fetched while it runs.

## People and movements: `person_*.glb`, `clips.glb`, `fun.glb`, `[fm]<number>_*.webp`

Microsoft Rocketbox avatar library, https://github.com/microsoft/Microsoft-Rocketbox, MIT licence.
Reduced for this app: facial bones folded into the head except the jaw and eyelids, movements
sampled at 15 a second, pictures scaled down and saved as WebP.
`f117`, the product manager, is `f017` restyled for this app: hair, face, clothes and jewellery.

> MIT License
>
> Copyright (c) Microsoft Corporation.
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction,
> including without limitation the rights to use, copy, modify, merge, publish, distribute,
> sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
> NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
> OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Furniture, surfaces and the view: `room.glb` and every other `.webp`

Poly Haven, https://polyhaven.com, CC0 (no attribution required). Models: sofa_02,
mid_century_lounge_chair, modern_coffee_table_01, CoffeeCart_01, potted_plant_01, potted_plant_02,
croissant, carrot_cake, strawberry_chocolate_cake, wall_clock, hanging_industrial_lamp. Surfaces:
herringbone_parquet, painted_brick, oak_veneer_01, marble_01, wool_boucle.

## Rules

- 8 MB in all; `pnpm budget` fails past it.
- Models hold no pictures inside: the app's content policy refuses the blob three.js opens them through.
  `art.test.mjs` checks this, and that every picture and bone the code names is here.
