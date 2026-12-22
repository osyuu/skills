---
paths:
  - "**/*.{dart,swift,css,scss,less,html,tsx,jsx,vue,svelte}"
---

# UI layout

Code should say **why an element is where it is** (centred, pinned to a corner, next to its sibling); a bare coordinate hides that and breaks when anything around it changes. Reach for, in order:

1. Layout containers: centre, stack, flex, grid.
2. A relationship: an anchor, an aligned edge, an overlay, a percentage.
3. Absolute positioning with fixed numbers, last.

Pushing an element into place with margins or offsets counts as a fixed number. The pairs below show the taste, not a list of allowed APIs; judge other cases and stacks the same way. In existing code, apply this to what you write and only mention the rest.

```
Centre        Bad   Positioned(left: 137, child: card)
              Good  Center(child: card)
Corner badge  Bad   badge.position(x: 312, y: 18)
              Good  avatar.overlay(alignment: .topTrailing) { badge }
Centre over   Bad   position: absolute; left: 137px
              Good  position: absolute; left: 50%; transform: translateX(-50%)
Spacing       Bad   margin-left: 24px on each child
              Good  gap: 24px on the parent
```
