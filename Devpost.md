

# Components

The fallback-view spec is not implemented; the spec is probably not needed - WebGL should be a requirement for this product.

# How Kiro was used
Spec mode paid off on very first try. It spelled out all assumed details, such as the following that was almost the opposite of what I wanted:

>hosts become servers mounted in racks, and virtual machines appear as indicators on each server's front panel

I wanted VMs to be first-class visuals. This would only have shown up in a broken implementation, leading to cycles of re-prompting.

Compared to the customary plan mode I am used to, Kiro spec was near-overwhelmingly detailed but welcome. In addition to VM mis-representation, several other aspects were exposed by going spec-first. For example, if, or how deep, non-VM resources were to be represented was conspicously missing in the initial server-centric outlook. In particular, I assumed NICs would be created with VMs automatically, even with visual pull-the-plug operation having real-life effect. This led to revision of the spec to a reusable _Equipment_ model that is well setup for future use as more resource types get supported. Another welcome viewpoint was fallback view for browsers without WebGL support. This was something I would have failed to plan for.

Then the single spec that Kiro created became too big; so I asked it to split it into one per feature, with a shared steering file having map of the specs.

I spent 2 days curating it to what I envisioned for the product, strongly resisting the temptation to start implementation.

## What was great
Features and outputs were polished on first implementation.

## Challenges
- Implementation took several hours and consumed more credits. Since the requirements are very detailed, this may be expected (despite spec mode's parallelization of tasks). But even smaller feature and bug fix specs took noticeably long. This again seems to make sense as every change was carefully traced through all existing requirements and consistency was ensured by the spec system; so it can be taken as the trade-off for avoiding multiple corrective prompting.
- I observed increased occurrences of Opus 5.5 model refusal (the security fallback feature from Claude) from the spec sub-agents during design generation (just false alarm from the project source, or maybe due to Kiro's way of crafting the sub-agent prompts). It almost always resulted in errors and inconsistencies in the design output, requiring corrective passes and worsening the above challenge. This is also risky if you haven't reviewed the agent transcript to catch the switch. It would be nice if Kiro availed an option to retry a rephrased prompt automatically.
