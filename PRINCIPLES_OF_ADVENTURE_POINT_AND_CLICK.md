# Principles of Point-and-Click Adventure Game Design

*Synthesized from Ernest Adams's **Fundamentals of Game Design** and Aaron A. Reed, John Murray & Anastasia Salter's **Adventure Games: Playing the Outsider**.*

A principle is not an arbitrary rule or a stylistic whim; it is a fundamental truth condensed into a **guide to action**. In a point-and-click adventure game, the player's primary faculty is **conceptual reason**—observing a fictional world, identifying causal relationships, and acting purposefully to overcome obstacles. Every design choice either honors the player's mind or sabotages it.

---

## 1. Anchor Every Puzzle in Objective Causality
**Guide to Action:** Every puzzle solution must follow intelligibly from the established facts of the game world so the player can deduce it by reason, never by brute-force trial and error ("moon logic").

- *Concrete:* In *King's Quest VI*, you cool a boiling swamp or soothe a guard using items whose physical or mythic properties were explicitly foreshadowed in the *Guidebook to the Land of the Green Isles*.
- *Concrete:* In *Irogonomi*, tying a scented *waka* poem to a flowering plum branch works because Lady Fujitsubo explicitly signals that words alone are "mere wind" without a seasonal branch—an actual Heian courtship custom.

## 2. Make the Protagonist an Observant Outsider
**Guide to Action:** Frame the protagonist as an outsider entering an unfamiliar or intricate social world (*Playing the Outsider*), so the player's act of inspecting every object and questioning every custom is naturally motivated rather than artificial.

- *Concrete:* Guybrush Threepwood in *The Secret of Monkey Island* wants to become a pirate but knows none of pirate culture; asking absurd questions about grog, sword-fighting insults, and trials feels earned.
- *Concrete:* Even as a handsome Heian noble, Lord Hikaru navigates closed inner pavilions, cryptic courtly poetesses, and hidden customs—giving the player a genuine reason to Look, Listen, and learn the unspoken rules of each space.

## 3. Treat Space as a Readable Narrative Landscape
**Guide to Action:** Construct every scene so its spatial composition communicates where the player can go, what matters, and what story occurred there—eliminating "pixel hunting" and visual ambiguity.

- *Concrete:* In *Day of the Tentacle*, the Edison mansion's crooked corridors, glowing time-machine pods, and framed portraits immediately establish both geography and eccentric character before a single line is clicked.
- *Concrete:* In *Irogonomi*, the vermilion arched bridge leads the eye directly across the koi pond toward the shaded *Shinden* veranda where Lady Fujitsubo sits behind the bamboo *sudare*, naturally framing the scene's central goal.

## 4. Keep Verbs Concrete, Distinct, and World-Matched
**Guide to Action:** Offer a tight, purposeful set of interaction verbs tailored to the fantasy of the world—enough to preserve real cognitive choice, few enough to eliminate tedious menu-checking.

- *Concrete:* LucasArts evolved from 15 cramped verbs (*Maniac Mansion*) to 9 (*Monkey Island 2*) to 3 context-rich icons (*Full Throttle*); Sierra's SCI1 icon bar (*Walk, Look, Hand, Talk, Special, Bag*) matched each action to a single glanceable silhouette.
- *Concrete:* *Irogonomi* replaces the generic "use" or "zipper" with a **Geta Sandal** (Walk/Default Interact) and a **Gilded Folding Fan** (Flirt/Court), turning the HUD itself into an expression of Heian romantic agency.

## 5. Make Inventory Objects Conceptual Tools, Not Mere Keys
**Guide to Action:** Give inventory items clear identities, descriptions, and multi-layered meanings so combining or presenting them rewards lateral insight rather than matching "red key to red lock."

- *Concrete:* In *Grim Fandango*, Manny's scythe, balloons, and bread loaf derive their solutions from what they *are* physically and thematically in the Land of the Dead.
- *Concrete:* In *Irogonomi*, a *Flowering Plum Branch* and a *Scented Waka Scroll* are meaningless alone in Heian etiquette, but together constitute a valid aristocratic love token.

## 6. Design Dialogue as Social Puzzle-Solving
**Guide to Action:** Structure conversations not as passive lore dumps, but as active exchanges where tone, observation, and social intelligence unlock information, alliances, or emotional shifts.

- *Concrete:* Insult Sword Fighting in *Monkey Island* transforms dialogue directly into a logical matching mechanic grounded in wit.
- *Concrete:* Conversing with Lady Fujitsubo rewards noticing her seasonal *kasane-no-irome* sleeve layers and choosing courtly verse over blunt advances.

## 7. Reward Every Interaction with Meaningful Feedback
**Guide to Action:** Never return a sterile, repetitive "I can't do that" to curious experimentation; answer failed or playful attempts with character-revealing commentary that reinforces the world's rules and humor.

- *Concrete:* Trying to pick up a live dog or drink questionable liquids in Sierra's *Leisure Suit Larry* and *Space Quest* yields witty narrator responses that make exploration intrinsically rewarding.
- *Concrete:* Trying to reach through Lady Fujitsubo's *sudare* with the Hand verb warns Hikaru that it is "a fast ticket to exile in Suma," teaching Heian boundaries through wit.

## 8. Protect Player Agency Against Unfair Dead Ends
**Guide to Action:** Never punish rational exploration with unrecoverable soft-locks ("walking dead" states) or unannounced instant death; if comedic failure exists, provide effortless Save/Load and immediate restoration (Adams's fairness principle).

- *Concrete:* Early Sierra titles frustrated players who forgot to pick up a bread crust in Chapter 1 needed in Chapter 5; later golden-era design (and modern revivals) keep required items accessible within their active act and provide multi-slot saving at any moment.
- *Concrete:* *Irogonomi* includes 3 persistent save slots, autosave, and portable `.json` save export/import accessible anytime from the top-bar Settings gear or Main Menu.

## 9. Align Pacing with Contemplative Immersion
**Guide to Action:** Let movement speed, soundscapes, and visual transitions support unhurried observation and atmosphere rather than twitch reflexes.

- *Concrete:* *Myst* and *King's Quest VI* immerse the player through measured footsteps, gentle musical motifs, and breathing ambient environments that invite lingering.
- *Concrete:* Lord Hikaru's composed strolling speed (`28 px/s`), drifting cherry blossom petals, normal-mapped twilight lanterns, and serene *koto*/*shakuhachi* garden music let the player inhabit Heian Kyoto at a noble's pace.

## 10. Separate World Truth (Content) from Mechanism (Engine)
**Guide to Action:** Keep the core simulation rules (pathfinding, occlusion sorting, verb dispatch, dialogue trees, save serialization) strictly decoupled from scene-specific stories, scripts, and art—so new chapters are authored as declarative world data rather than brittle one-off code.

- *Concrete:* Classic engines like LucasArts' **SCUMM** and Sierra's **SCI** succeeded precisely because designers could build dozens of distinct rooms, puzzles, and entire games on a single coherent architecture.
- *Concrete:* *Irogonomi*'s `src/engine/` contains zero hardcoded story text, characters, or items—everything lives declaratively in `public/content/game.json` and `public/content/scenes/*.json`.
