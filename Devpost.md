

# How Kiro was used
Spec mode paid off on very first try. It spelled out all assumed details, such as the following that was almost the opposite of what I wanted:

>hosts become servers mounted in racks, and virtual machines appear as indicators on each server's front panel

I wanted VMs to be first-class visuals. This would only have shown up in a broken implementation, leading to cycles of re-prompting.

Compared to the customary plan mode I am used to, Kiro spec was near-overwhelmingly detailed but welcome. In addition to VM mis-representation, several other aspects were exposed by going spec-first. For example, if, or how deep, non-VM resources were to be represented was conspicously missing in the initial server-centric outlook. In particular, I assumed NICs would be created with VMs automatically, even with visual pull-the-plug operation having real-life effect. This led to revision of the spec to a reusable _Equipment_ model that is well setup for future use as more resource types get supported. Another welcome viewpoint was fallback view for browsers without WebGL support. This was something I would have failed to plan for.

Then the single spec that Kiro created became too big; so I asked it to split it into one per feature, with a shared steering file having map of the specs.

I spent 2 days curating it to what I envisioned for the product, strongly resisting the temptation to start implementation.