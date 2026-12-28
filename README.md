<div align="center">

# Squad Combat Initiative

**Run big D&D 5e fights as readable squads without losing individual combatants.**

[![Latest Release](https://img.shields.io/github/v/release/GnollStack/Squad-Combat-Initiative?label=Latest%20Release&style=flat-square)](https://github.com/GnollStack/Squad-Combat-Initiative/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/GnollStack/Squad-Combat-Initiative/squad-combat-initiative.zip?label=Downloads&style=flat-square&color=green)](https://github.com/GnollStack/Squad-Combat-Initiative/releases)
[![Latest Downloads](https://img.shields.io/github/downloads/GnollStack/Squad-Combat-Initiative/latest/squad-combat-initiative.zip?label=Latest%20Downloads&style=flat-square)](https://github.com/GnollStack/Squad-Combat-Initiative/releases/latest)
[![Foundry VTT v14](https://img.shields.io/badge/Foundry-v14-orange?style=flat-square)](https://foundryvtt.com)
[![Patreon: Bazaar Patron](https://img.shields.io/badge/Patreon-Bazaar%20Patron-F96854?style=flat-square&logo=patreon&logoColor=white)](https://www.patreon.com/cw/GnollStack)
[![Discord: Bakshi's Bazaar](https://img.shields.io/badge/Discord-Bakshi%27s%20Bazaar-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/tcdYk54fxC)

*Group combatants into squads with shared initiative, captains, and morale.*

[Preview](#preview) · [Quick Start](#quick-start) · [Features](#features) · [Use It For](#use-it-for) · [Installation](#installation) · [Changelog](https://github.com/GnollStack/bakshis-bazaar-archives/blob/main/squad-combat-initiative/CHANGELOG.md) · [Compatibility](#compatibility) · [API](#developer-api) · [Bakshi's Bazaar](#bakshis-bazaar) · [Community](#community) · [Contributing](#contributing) · [AI Use](#ai-assisted-development) · [License](#license-permissions)

</div>

---

<div align="center">

## Feature Index

| Feature | What it does |
| :--- | :--- |
| **[Squads and presets](#combat-groups)** | Name, color, and organize combatants; reuse squad configurations. |
| **[Encounter squads](#encounter-squads)** | Place a dnd5e Encounter actor and its members become one squad. |
| **[Group initiative](#group-initiative)** | Keep individual rolls or share one roll, and order squads together with six calculation modes. |
| **[Tracker controls](#group-header-controls)** | Roll, skip, rally, rename, and change squad icons from the sidebar or popout. |
| **[Display and visibility](#group-header-controls)** | Choose card detail, collapse members, and control player morale summaries. |
| **[Captains and morale](#squad-morale)** | Let leaders and casualties affect whether living members hold or break. |
| **[Carousel squad cards](#carousel-squad-cards)** | Collapse squads to one card each in Carousel Combat Tracker. |

*Individual Foundry combatant rows remain available beneath each squad card.*

</div>

---

<div align="center">

<a id="preview"></a>

## Preview

</div>

<div align="center">

<img width="980" height="585" alt="Foundry, Banner and Classic squad cards in the combat tracker" src="https://raw.githubusercontent.com/GnollStack/bakshis-bazaar-archives/main/squad-combat-initiative/images/squad-combat-initiative-card-styles.png" />

*The same encounter in three styles, from a narrow squad stripe to tinted controls.*

</div>

---

<div align="center">

<a id="quick-start"></a>

## Quick Start

</div>

1. Install and enable **Squad Combat Initiative** in your world.
2. Start a D&D 5e combat with several combatants.
3. Use **Add Squad** to create a group from selected canvas tokens, or create an empty group.
4. Open **Auto Group** to preview squads by actor or disposition. Set a maximum size or leave it blank, then uncheck any squads you want to skip.
5. Roll a squad from its header. Members roll individually, and the group receives a calculated initiative.

---

<div align="center">

<a id="features"></a>

## Features

</div>

Each squad appears as a card in the combat tracker, with its members listed underneath. Expand a section below for controls, settings, and mechanics.

<a id="combat-groups"></a>

<details>
<summary><strong>Squad setup, assignment, and presets</strong></summary>

**Create expanded squad cards in the sidebar and tracker popout.**

Create custom groups from selected tokens, build empty groups for drag/drop setup, or auto-group combatants by actor or token disposition. Existing groups are skipped unless you choose to regroup them.

With Veiled Names enabled, the tracker and Carousel use each viewer’s squad and captain labels. Older squads whose titles match a current member’s actor name, including numbered duplicates such as **Bone Devil 2**, use the same concealment rule. The GM keeps the saved title. Set a public squad alias in Veiled Names to choose exactly what players see.

| Method | What it does |
| --- | --- |
| Add Squad | Creates a custom group from selected canvas tokens or an empty group. |
| Auto Group | Preview squads, limit their size, and optionally apply a preset. |
| More → Manage squad | Add reinforcements, split, merge, regroup, select survivors, or save a preset. |
| Drag and Drop | Moves combatants between squads or into the explicit Ungrouped area; cross-combat drops are rejected. |
| Assign | Keyboard-accessible assignment from each member row or its context menu. |

**Running a changing encounter**

- Select tokens on the canvas and choose **More → Manage squad → Add reinforcements**. They can join combat and the squad together. Use **Assign selected** for combatants already in the encounter.
- **Split squad** moves the members you check into a new squad with the same rules. A selected captain goes with them. Earlier casualties stay with the original squad.
- **Merge squads** keeps the receiving squad’s settings and captain. If it has no captain, it takes the other squad’s captain. Starting strengths and casualty histories combine. The other squad is removed.
- **Regroup by type** opens Auto Group for just this squad. This is useful after placing a mixed D&D 5e Encounter. For example, a maximum size of six divides 24 guards into four squads. The preview shows who moves and warns about replaced squads. Hover over a proposed squad to see its members.
- **Select living members** selects surviving tokens on the current scene. **Save as preset** copies the squad’s appearance and rules into the preset editor.

Moving members clears their previous squad morale. Regrouping removes emptied source squads and their history. Use Merge when you want the combined casualty count to carry over. A member leaving Shared mode gets any replaced individual roll back before the new squad’s rules apply.

<div align="center">

<img width="400" height="740" alt="Create Squad dialog with presets" src="https://raw.githubusercontent.com/GnollStack/bakshis-bazaar-archives/main/squad-combat-initiative/images/squad-combat-initiative-create-squad.png" />

*The Create Squad dialog, with its preset dropdown.*

</div>

**Group presets** let you save a squad's configuration (name, icon, color, initiative mode, discipline, morale trigger) and reapply it from the Create Squad dialog in any later combat. Tick *Save these settings as a preset* when creating a group, then pick it from the *Preset* dropdown next time. Use **Presets** in the tracker toolbar to create, edit, rename, or delete presets. Presets omit members, captains, rolls, visibility, and encounter morale state. The developer API supports the same operations.

</details>

<a id="encounter-squads"></a>

<details>
<summary><strong>Encounter squads</strong></summary>

**Place an Encounter and start with a squad.**

When you place a dnd5e Encounter actor and its members join combat, they become one squad named after the Encounter, with its icon and your default initiative mode. The first Important NPC becomes captain.

dnd5e doesn't add placed members to combat by default, so set its Encounter **Placement Options** to **Add to Combat** or **Add to Combat and Roll Initiative**. With **Do Nothing**, no squad is created.

Turn this off with the **Encounter Squads** setting.

</details>

<a id="group-initiative"></a>

<details>
<summary><strong>Initiative modes, manual scores, and captains</strong></summary>

**Keep individual rolls while sorting the squad as a unit.**

Each grouped combatant still rolls normally. The group initiative is calculated from member results using the selected mode.

The original combatant rolls remain unchanged, except in Shared mode. Squad Combat Initiative orders finalized groups through Foundry's combat comparator, so large or tied groups stay contiguous without fractional initiative offsets. Changing mode or captain after a roll always recalculates from the original member results.

| Mode | Calculation |
| --- | --- |
| Average | Rounded mean of member initiatives. |
| Highest | Best member initiative. |
| Lowest | Worst member initiative. |
| Median | Middle member initiative. |
| Captain | Uses the captain's initiative, with a safe fallback if needed. |
| Shared | One roll for the whole squad; every member carries that value. |

Empty and partially rolled squads have no computed aggregate. A manually assigned squad score persists through cosmetic edits and reloads until a member initiative, membership, mode, or captain changes, or you reset it. Assigning a manual score fills only unrolled members with that score; existing rolls stay intact, except in a Shared squad, where every member takes it. SCI reordering preserves the active combatant and rebuilds turn order on every client.

Manual group rolls use dnd5e actor-aware initiative, so bonuses, fixed initiative, advantage/disadvantage settings, and system roll configuration still apply.

| Input | Group roll |
| --- | --- |
| Click | Normal |
| Alt + Click | Advantage |
| Ctrl/Cmd + Click | Disadvantage |

Click the squad initiative score to edit it, or focus it and press Enter/Space. Inline editing accepts locale-safe values. Group-aware **Roll All** and **Roll NPCs** retain native rolling behavior.

#### Captains

**Put a leader inside the group.**

A captain can be chosen during group creation, set from the edit dialog, toggled from a combatant row, or changed through a context menu. Captain initiative mode uses that combatant's roll as the group initiative.

If morale is enabled, a captain dropping to 0 HP or becoming defeated can trigger a captain-death morale check. Deleted or removed captains are cleared from the group so captain-mode initiative can recover cleanly.

#### Shared mode

**Roll once for the whole squad.**

Every member acts on the same number. Shared is the one mode that changes member initiatives, and it works for squads of different creatures.

| When | What happens |
| --- | --- |
| You click the squad's **Roll** | One roll, for the captain if one is set and alive, otherwise for the first living member. |
| A member rolls alone first | That roll becomes the squad's value, such as a player rolling their character. |
| **Roll All** or **Roll NPCs** | Each native roll still posts to chat, then every member takes the captain's or first living member's result. Unrolled player characters in the squad take it too. |
| Someone joins the squad | They take the squad's value, before or after combat starts. |
| You edit one member's initiative | The whole squad moves with it. |
| The squad leaves Shared mode, or a member leaves the squad | Native rolls that were replaced come back. |

</details>

<a id="group-header-controls"></a>

<details>
<summary><strong>Tracker controls, visibility, and display settings</strong></summary>

**Follow the turn from the squad card.**

The active card shows the current member, how many eligible members follow that member in the squad, and the next visible squad or individual. Click the current member to center a visible token. Turn progress follows the tracker when you rewind, skip or reorder turns. Minimal cards keep the compact heading. When only part of a squad has rolled, a manager can see how many rolls remain.

New squads start unpinned unless the world has saved a different preference. Existing squad pins stay as they were.

Cards show the squad icon/color, name, prominent initiative, captain, member count, and morale summary when enabled. The mode sits beside the member count to save a row. Compact spacing retains labeled actions, and collapse hides members while retaining the summary and actions.

<div align="center">

<img width="980" height="585" alt="GM views in dark and light themes alongside a light-theme player view with concealed NPC names" src="https://raw.githubusercontent.com/GnollStack/bakshis-bazaar-archives/main/squad-combat-initiative/images/squad-combat-initiative-card-themes.png" />

*Each player keeps their Foundry theme. Here the GM can see the guards’ names and the player sees concealed names.*

</div>

| Control | Action |
| --- | --- |
| Pin | Keep a group expanded during auto-collapse. |
| More → Manage squad | Add reinforcements, split or merge squads, or save a preset. |
| More → Morale overview | Review morale and check members who still need a roll. |
| More → Reset initiative | Clear member initiatives and the squad score. |
| Roll | Roll group initiative. |
| Skip | Advance outside the active squad, honoring defeated skipping, round rollover, turn hooks, and world time. No eligible outside member leaves combat unchanged. |
| Select | Select all group tokens on the canvas. |
| Visibility | Hide or reveal the group. |
| Morale | Roll morale for the group, when morale is enabled. |
| Rally | Reroll morale for broken members, when morale is enabled. |
| More → Clear morale | Clear this squad's morale flags and effects. |
| More → Delete squad | Delete the squad and clear its morale without deleting combatants. |

Visible secondary controls provide pinning, token selection, visibility, and editing. The three-dot **More** menu occupies a fixed slot, so pinning does not wrap it onto another row. It closes when clicking or moving keyboard focus outside, pressing Escape, or choosing an action. Primary actions have labels; unavailable and pending actions cannot execute. Hover or focus an unavailable action to learn why, such as all members already having rolled or no living broken members to rally. Right-click also provides group actions.

**Card Appearance**

Open **Configure Settings → Squad Combat Initiative → Combat tracker → Card Appearance** to set the world’s card style. The preview stays in the dialog until you save. All players see the chosen style in their own Foundry theme.

- **Foundry** (default) uses a narrow squad stripe, neutral controls and a warm outline for the active turn.
- **Banner** adds a wash of squad color behind the heading.
- **Classic** gives the border, initiative score and controls a stronger tint.

Adjust **Squad color intensity** or open **Customize colors** to override the card border, active turn and header tint. Use the arrow beside one color to return it to Automatic. **Restore defaults** resets the preview. Choose **Save Changes** to apply it.

<div align="center">

<img width="984" height="737" alt="Card Appearance settings with the color controls and live preview in dark and light themes" src="https://raw.githubusercontent.com/GnollStack/bakshis-bazaar-archives/main/squad-combat-initiative/images/squad-combat-initiative-card-appearance.png" />

*Preview your changes and choose **Save Changes** to apply them to the world.*

</div>

**New squad colors** offers the Muted and Original palettes. New squads use a free color when possible. Existing squads and saved presets keep their colors. Edit a squad to change its individual accent. Appearance also applies to the module’s Carousel cards and new chat cards.

On a narrow tracker, action icons give way to the labels. Controls can move to another line when they need more room.

In **Configure Settings → Squad Combat Initiative**, **GM Squad Card Detail** is saved independently for each GM or Assistant in the current world and applies to both sidebar and popout:

| Detail | Squad information shown |
| --- | --- |
| Full (default) | Name, initiative, member count, mode, captain, and morale summary when enabled. |
| Compact | Name, initiative, member count, and mode. |
| Minimal | Name and initiative. |

All levels retain the icon/color accent, hidden-squad indicator, controls, and individual member rows with their badges. Changing detail does not change another user's view or squad data. Display settings refresh open trackers without a reload.

GMs and Assistants can **click the squad title to rename it directly**. Press Enter or click away to save; Escape cancels. Names must contain text and may be up to 200 characters. Click the **squad icon** to choose a new image with Foundry's image picker. Both controls are keyboard accessible and available at every detail level. These edits change only the squad's appearance and keep their originating encounter when another tracker is selected.

Expansion state is saved per user and combat. Optional auto-collapse keeps the active squad visible and respects pinned squads. Hovering a squad can highlight its visible tokens.

#### Visibility

**Choose how tracker visibility and canvas visibility relate.**

| Mode | Behavior |
| --- | --- |
| Bidirectional | Tracker and canvas visibility stay in sync. |
| Tracker Only | Group visibility controls combat tracker visibility only. |


Hidden groups are hidden from players and shown muted to managers. Player cards summarize permitted members only, omit hidden captains and member details, and disappear for empty or all-hidden squads. Highlights respect token visibility.

With morale enabled, **Player Morale Visibility** controls SCI's tracker summaries and individual morale badges: **GM Only** (default) hides both from players; **Visible Members** shows information only for members that player can see. This is a display preference: chat messages and Foundry condition icons retain their own visibility. It does not hide underlying document data or change morale mechanics.

</details>

<a id="squad-morale"></a>

<details>
<summary><strong>Morale rules, outcomes, and cleanup</strong></summary>

**Make squads react to losses.**

The optional morale system tracks who holds and who breaks when a squad loses members or its captain falls.

**Living**, **Holding**, and **Broken** summaries exclude defeated members and members at 0 HP. Holding and Broken count living members with a recorded pass or failure; members who have not checked morale count only as Living.

For each living member:

```text
Roll: 1d20 + WIS modifier + floor(CR) + mob confidence
DC:   10 + casualty count
```

Casualties include defeated combatants, combatants at or below 0 HP, and deleted group members tracked by the module. Reassignment changes the roster rather than adding a casualty. HP loss, defeated status, and captain deletion share one deduplicated captain response.

| Discipline | Roll mode |
| --- | --- |
| Expendable | Disadvantage, `2d20kl` |
| Standard | Normal, `1d20` |
| Elite | Advantage, `2d20kh` |
| Fearless | Immune to morale checks |

Morale can be triggered manually, by casualty threshold, by captain death, or per-turn when an eligible combatant starts its turn. Combatants that already have morale status are skipped by auto-checks until morale is cleared or rallied.

**Morale overview**

Click the morale summary or choose **More → Morale overview**. Check starting strength, casualties, DC, confidence and each living member’s status. **Check remaining** rolls only unchecked survivors. The casualty prompt uses that same rule. **Morale** on the main card still rolls for every living member.

**Select broken** selects survivors who failed. **Select fleeing** narrows that to members with an active Fleeing effect from this squad’s combat. You decide where to move them. Linked tokens share actor conditions, while each morale result keeps its own source.

#### Outcomes and cleanup

The failure effect is configurable:

| Setting | Effect |
| --- | --- |
| Frightened | Applies dnd5e's built-in `frightened` status. |
| Prone | Applies dnd5e's built-in `prone` status. |
| Fleeing | Applies `Fleeing`, which SCI adds to dnd5e's conditions. It appears in the token HUD and condition immunity lists, and immune actors ignore it. |
| None | Records morale status without applying a status effect. |

**Morale Effect Duration** sets how many rounds the effect lasts; 0 means until it is removed. A timed effect ends at the start of the turn of whoever was acting when it was applied, and stays on the actor as an expired effect until combat ends. The combatant stays Broken until rallied or cleared.

Morale effects carry combat and combatant origins. Reassignment, ungrouping, combatant deletion, group deletion, and encounter deletion clear the departing source while preserving other SCI sources and unrelated effects. Linked tokens still share actor-level conditions. Legacy effects migrate only when their origin is unambiguous; ambiguous legacy effects remain unchanged for manual review. Fearless checks and rallies clear existing SCI failures.

Rally rerolls only living combatants currently marked as broken. A successful rally marks the combatant as holding and clears morale effects. A failed rally leaves the combatant broken and reapplies the configured failure effect.

Morale chat cards are GM-only and include DC, modifier, and result breakdowns.

</details>

<a id="carousel-squad-cards"></a>

<details>
<summary><strong>Carousel Combat Tracker squad cards</strong></summary>

**Turn a long carousel into one card per squad.**

[Carousel Combat Tracker](https://foundryvtt.com/packages/combat-tracker-dock) by [TheRipper93](https://foundryvtt.com/creators/theripper93/) is a separate module, and this feature builds on it. SCI doesn't include or change any of its files.

With Carousel enabled, go to **Configure Settings → Squad Combat Initiative → Carousel Settings** and tick **Show squad cards in the carousel**. Each squad collapses to one card, and the squad taking its turn opens up with the current member in view. Ungrouped combatants keep their normal portraits. If Carousel isn't enabled in the world, the button is greyed out and says why. Carousel can slow initiative rolls in large encounters even with squad cards off.

| Expand direction | How a squad opens |
| --- | --- |
| Along the carousel (default) | Members sit beside the card in the bar. |
| Away from the carousel | Members drop down from the card, or open upward if there isn't room below. A vertical carousel opens sideways. |
| One at a time | One member sits beside the card, so the bar stays the same width. A counter and arrows on the card step through the squad. |

<div align="center">

<img width="863" height="113" alt="A squad's members beside its card in the carousel" src="https://raw.githubusercontent.com/GnollStack/bakshis-bazaar-archives/main/squad-combat-initiative/images/squad-combat-initiative-carousel-squads.png" />

*Along the carousel.*

</div>

<div align="center">

<img width="167" height="624" alt="A squad opening downward from its card" src="https://raw.githubusercontent.com/GnollStack/bakshis-bazaar-archives/main/squad-combat-initiative/images/squad-combat-initiative-carousel-stack.png" />

*Away from the carousel, with the current member first.*

</div>

<div align="center">

<img width="536" height="113" alt="A squad card showing one member at a time" src="https://raw.githubusercontent.com/GnollStack/bakshis-bazaar-archives/main/squad-combat-initiative/images/squad-combat-initiative-carousel-one-at-a-time.png" />

*One at a time.*

</div>

| Member order | What you see |
| --- | --- |
| Turn order (default) | The list stays still and the current member moves along it. |
| Current member first | The current member stays next to the card, and whoever just acted moves to the end. |

The scroll wheel moves through an open squad without changing the combat. The view catches up to the current member on the next turn.

| On a card | What it does |
| --- | --- |
| Click | Opens or collapses the squad on your own screen until the turn moves to another squad. Anyone can do this. |
| Pin | Keeps the squad open for everyone. It's the same pin as in the tracker, and only GMs and Assistants can change it. |
| Hover | Highlights the squad's tokens, following your highlight setting. |
| Right-click | Roll, Skip, Morale, Rally, select tokens, and hide or show the squad, for GMs and Assistants. |

**Carousel Settings** also has these options:

| Setting | Default |
| --- | --- |
| Members shown when expanded | 5 |
| Mini portraits on a collapsed card | 3 |
| Squads that collapse | All squads, or keep friendly squads expanded |
| Defeated members | Show them dimmed, or count them only |
| Fade the edges of expanded squads | On; only a side with more members hidden fades |
| Show the squad's health on the card | On; only GMs and Assistants see it |
| Highlight the squad that's up next | On |
| Dim fully defeated squads | On |
| Show initiative, Broken members, and the captain's crown | On |

Players only see what they could already see: hidden squads have no card, Broken counts follow **Player Morale Visibility**, and initiative follows Carousel's **Hide Enemy Initiative**. Squad members can't be dragged to reorder while cards are on.

</details>

---

<div align="center">

<a id="use-it-for"></a>

## Use It For

</div>

| Use case | What it looks like |
| --- | --- |
| **Large enemy waves** | Combine many similar creatures into readable squads. |
| **Military encounters** | Give units names, colors, captains, and morale. |
| **Large battles in Carousel Combat Tracker** | Collapse squads to one card each and expand only the squad taking its turn. |
| **Prepared encounters** | Place a dnd5e Encounter actor and its members become one squad. |
| **Boss support crews** | Make minions act together while still tracking their individual bodies. |
| **Stealth or reinforcements** | Hide a whole group from players until it joins the fight. |

<details>
<summary><strong>Recipe: guards with a captain</strong></summary>

1. Select the guard tokens.
2. Click **Add Squad**.
3. Name the group "North Gate Patrol".
4. Assign the sergeant as captain.
5. Set initiative mode to **Captain**.
6. Enable morale and use **Captain Death** or **Both** as the trigger.

The guards roll together in the tracker, but the sergeant's fate matters.

</details>

<details>
<summary><strong>Recipe: a big fight in the carousel</strong></summary>

1. Install and enable **Carousel Combat Tracker**.
2. Open **Carousel Settings** and tick **Show squad cards in the carousel**.
3. Set **Expand direction** to **One at a time** if your carousel is crowded, or **Away from the carousel** to see more of the squad at once.
4. Group your combatants and start combat.

Each squad takes one spot in the bar until its turn comes around.

</details>

<details>
<summary><strong>Recipe: fast auto-grouping</strong></summary>

| Encounter shape | Good option |
| --- | --- |
| Many identical actors | Auto-group by actor. |
| Mixed hostile and neutral groups | Auto-group by disposition. |
| Hand-built squads | Create empty groups and drag combatants into them. |

</details>

---

<div align="center">

<a id="installation"></a>

## Installation

</div>

1. Foundry -> **Add-on Modules** -> **Install Module**.
2. Search "Squad Combat Initiative", or paste this manifest URL:

   ```text
   https://github.com/GnollStack/Squad-Combat-Initiative/releases/latest/download/module.json
   ```

3. Enable **libWrapper** and **Squad Combat Initiative** in your world.

| Requirement | Version |
| --- | --- |
| Foundry VTT | v14 only, build 14.367 or later; verified on 14.371 |
| [D&D 5e System](https://github.com/foundryvtt/dnd5e) | 6.0.6 or later; verified on 6.1.2 |
| [libWrapper](https://github.com/ruipin/fvtt-lib-wrapper) | Required; tested with 1.13.5.1 |
| [Carousel Combat Tracker](https://foundryvtt.com/packages/combat-tracker-dock) by [TheRipper93](https://foundryvtt.com/creators/theripper93/) | Optional; tested with 5.1.1 |

<details>
<summary><strong>Upgrading from 14.1.x or earlier</strong></summary>

**Since 14.2.0, SCI provides the grouping interface while enabled.** Foundry and dnd5e's native grouping controls are disabled. Existing native group documents and saved membership are preserved; native-only members appear **Ungrouped** until you explicitly assign them to SCI squads. No automatic conversion occurs. Disabling SCI and reloading restores native grouping.

After updating, reload every connected client.

</details>

---

<div align="center">

<a id="compatibility"></a>

## Compatibility

</div>

**Foundry VTT:** v14 only, build 14.367 or later; verified on **14.371**. Foundry V13 worlds should stay on the final 13.x module release.

**Game system:** **dnd5e** 6.0.6 or later; verified on **6.1.2**. Worlds on dnd5e 5.x should stay on module version 14.3.0, the last release that supports them.

**Required modules:** **libWrapper**, for group ordering and group-aware **Roll All** and **Roll NPCs**. Keep it enabled.

**Optional modules:** [Carousel Combat Tracker](https://foundryvtt.com/packages/combat-tracker-dock) by [TheRipper93](https://foundryvtt.com/creators/theripper93/), tested with **5.1.1**, for squad cards in the carousel. SCI works without it. If a future Carousel version changes what SCI relies on, you get the normal carousel instead.

---

<div align="center">

<a id="developer-api"></a>

## Developer API

</div>

Access:

```javascript
const api = game.modules.get("squad-combat-initiative").api;
```

Other modules can wait for readiness:

```javascript
Hooks.on("squad-combat-initiative.apiReady", (api) => {
  // API is ready.
});
```

#### Group management

```javascript
api.createGroup(combat, data, tokens)
api.autoGroupCombatants(combat, options)
api.deleteGroup(combat, groupId, options)
api.editGroup(combat, groupId, data)
api.getGroups(combatants, combat)
api.addCombatantsToGroup(combat, groupId, combatantIds)
api.removeCombatantFromGroup(combat, combatantId)
api.getGroupPresets()
api.saveGroupPreset(name, data)
api.updateGroupPreset(presetId, data)
api.deleteGroupPreset(presetId)
```


Auto Group also accepts `maxSize` (0 for unlimited, otherwise an integer of at least 2) and `presetId`. Presets supply appearance and rules. Actor or disposition names still identify each proposed squad.

#### Initiative, captain, and visibility

```javascript
api.rollGroupInitiative(combat, groupId, options)
api.skipGroupTurn(combat, groupId)
api.setGroupInitiative(combat, groupId, value)
api.resetGroupInitiative(combat, groupId)
api.finalizeGroupInitiative(combat, groupId, options)
api.setCaptain(combat, groupId, combatantId)
api.removeCaptain(combat, groupId)
api.toggleGroupVisibility(combat, groupId)
```


#### Morale

```javascript
api.rollMorale(combat, groupId)
api.rollMoraleSingle(combat, groupId, combatantId)
api.rallyMorale(combat, groupId, combatantId)
api.clearMorale(combat, groupId, combatantId)
api.clearMoraleEffect(combatant)
api.checkAutoMorale(combat, combatant)
api.getLivingMembers(combat, groupId)
api.getDeadMembers(combat, groupId)
api.getCasualtyCount(combat, groupId)
```


#### Utilities and constants

```javascript
api.generateGroupId()
api.isGM()
api.canManageGroups()
api.calculateAverageInitiative(values)
api.calculateGroupInitiative(values, mode, captainValue)
api.clearAllTokenHighlights()
api.expandStore

api.MODULE_ID
api.UNGROUPED
api.CONSTANTS
api.INITIATIVE_MODE
api.MORALE_TRIGGER
api.DISCIPLINE
api.VISIBILITY_SYNC_MODE
api.HIGHLIGHT_VISIBILITY
api.DEBUG_LEVELS
```


Mutation methods return promises and run on the active GM; await them before reading changed documents. Preset creation/update returns a preset ID, deletion returns a boolean, and `skipGroupTurn` returns whether it advanced. `getGroups` returns a Map. Morale group/rally results contain `passed` and `failed` arrays; single checks return an entry. Fearless outcomes instead return `{skipped: true, reason: "Fearless"}` (rally also includes `rallied`). Empty/inapplicable morale requests can return null. Existing API argument order and names remain supported.

<a id="example-macros"></a>

<details>
<summary><strong>Example macros</strong></summary>

**Auto-group hostile combatants by disposition.**

```javascript
const api = game.modules.get("squad-combat-initiative").api;
const combat = game.combat;
if (!combat) return ui.notifications.warn("No active combat.");

const hostileCombatants = combat.combatants.filter(
  (combatant) => combatant.token?.disposition === CONST.TOKEN_DISPOSITIONS.HOSTILE
);

await api.autoGroupCombatants(combat, {
  combatants: hostileCombatants,
  groupBy: "disposition",
  includeGrouped: false,
});
```

**Rally a group by name.**

```javascript
const api = game.modules.get("squad-combat-initiative").api;
const combat = game.combat;
if (!combat) return ui.notifications.warn("No active combat.");

const targetName = "Goblin Squad";
for (const [groupId, group] of api.getGroups(combat.combatants, combat)) {
  if (group.name !== targetName) continue;
  const result = await api.rallyMorale(combat, groupId);
  if (result?.skipped) ui.notifications.info(`Fearless: ${result.rallied ?? 0} cleared.`);
  else if (result) ui.notifications.info(`${result.passed.length} rallied, ${result.failed.length} still broken.`);
  break;
}
```

**Roll initiative for all groups.**

```javascript
const api = game.modules.get("squad-combat-initiative").api;
const combat = game.combat;
if (!combat) return ui.notifications.warn("No active combat.");

for (const [groupId] of api.getGroups(combat.combatants, combat)) {
  if (groupId === api.UNGROUPED) continue;
  await api.rollGroupInitiative(combat, groupId);
}
```

</details>

---

<div align="center">

<a id="bakshis-bazaar"></a>

## Bakshi's Bazaar

*Squad Combat Initiative is free. My premium modules are released as **Bakshi's Bazaar** for [Bazaar Patrons](https://www.patreon.com/cw/GnollStack) and install through Foundry's Premium Content.*

</div>

| Module | What it adds |
| --- | --- |
| **[5e Activity Importer](https://foundryvtt.com/packages/5e-activity-importer)** | Adds activities and Active Effects to dnd5e Items from YAML, or imports complete Items together with 5e Item Importer. |
| **[Custom Currency 5e](https://foundryvtt.com/packages/custom-currency-5e)** | Custom coins, exchange rates, regional markets, and physical coin items on native dnd5e sheets. |
| **[FileSmith](https://foundryvtt.com/packages/filesmith)** | Folder colors, multi-select, clipboard actions, and move undo for Foundry's sidebar. |
| **[Immersive Vision FX](https://foundryvtt.com/packages/immersive-vision-fx)** | Soft vision and light edges, creature vision profiles, cave light, and eyeshine. |
| **[Traffick](https://foundryvtt.com/packages/traffick)** | Party trading, merchant catalogs, perceived prices, and appraisal checks for dnd5e. |

A Bazaar Patron membership includes:

- Every Bakshi's Bazaar premium module while your membership is active, including ongoing updates and new modules as they're added.
- Patron-only channels in the [Bakshi's Bazaar Discord](https://discord.gg/tcdYk54fxC).
- Priority module support.
- A direct place to share feedback and feature suggestions. Suggestions are welcome and taken seriously, but development priorities remain at my discretion.

Everyone is welcome in the [Bakshi's Bazaar Discord](https://discord.gg/tcdYk54fxC): the public channels cover release announcements, questions, and feature ideas, and patrons also get the patron-only channels and priority support. Bug reports for Squad Combat Initiative still go to [GitHub issues](https://github.com/GnollStack/Squad-Combat-Initiative/issues), as described under Community.

---

<div align="center">

<a id="community"></a>

## Community

</div>

- **Report bugs** — [open an issue](https://github.com/GnollStack/Squad-Combat-Initiative/issues) with your Foundry version, dnd5e system version, module version, steps to reproduce, console logs, and screenshots or short clips when useful.
- **Ask on Discord** — anyone can ask questions in the public channels of the [Bakshi's Bazaar Discord](https://discord.gg/tcdYk54fxC). Bazaar Patrons get priority support in the patron-only channels.
- **Request features** — tell me what happened at your table and what you wish the module could do.
- **Star the repo** — if the module is useful at your table, a star helps other GMs find it.
- **Watch releases** — follow the repo for updates, compatibility notes, and new feature releases.

---

<div align="center">

<a id="contributing"></a>

## Contributing

</div>

Bug reports, feature ideas, reproduction notes, documentation fixes, and localization ideas are welcome.

I am not generally accepting unsolicited code PRs for features, refactors, architecture, or behavior changes. This is still my module and my codebase; I will decide how features are designed and implemented unless I explicitly say otherwise.

- **Bug reports** — include Foundry version, dnd5e system version, module version, a console log, and the steps to reproduce. Screenshots or short clips help a lot.
- **Feature requests** — tell me what happened at your table and what you wish the module could do.
- **Pull requests** — please do not open code PRs unless I ask for one. Open an issue with the idea instead.
- **Code ownership** — core implementation, architecture, and release decisions remain with me unless stated otherwise.
- **Translations and docs** — typo fixes, wording suggestions, and localization ideas are welcome by issue first. I do not have a public translation setup yet, so I will fold useful wording in myself.

I may adapt, decline, or implement submitted ideas. Any accepted contribution or submitted project material may be released under the same EULA as the rest of the module.

---

<div align="center">

<a id="ai-assisted-development"></a>

## AI-Assisted Development

</div>

This module is developed and maintained with the help of AI-assisted tools for coding, debugging, and testing.

I care about the quality, behavior, performance, security, and long-term maintainability of this module, and I take full responsibility for what ships. AI assistance does not replace review, testing, debugging, or security and design judgment.

AI is used here as a tool under my direction to make Foundry better and allow for long term module support while still having a life outside of building and maintaining my free and premium modules.

If you are uncomfortable using software developed with AI-assisted tools, this module is not for you.

---

<div align="center">

<a id="license-permissions"></a>

## ⚖️ License & Permissions

</div>

### Proprietary EULA

This module is licensed under the **GnollStack Proprietary EULA**.
It is a **source-available proprietary EULA**: the source is visible for review and personal table use, but redistribution and commercial use remain restricted by the license.
It is **Free for Personal Use**, meaning you can use it in your home games, stream it, or modify it for your own table without restriction.

However, **Commercial Redistribution is Strictly Prohibited.**
You may **NOT** sell this module, bundle it within paid content (such as Patreon maps or adventures), or host it as a commercial service without prior written consent.

### Commercial Licensing

I am open to partnerships! If you are a map maker, adventure writer, or developer who wishes to use this module commercially, please contact me. I offer commercial licenses for:

* Bundling this module with paid VTT content.
* Official integration into commercial systems.
* Custom feature development for your specific product.

### Contact

For licensing inquiries or permission slips:

* **Discord:** `GnollStack` (Preferred)
* **Email:** `Somedudeed@gmail.com`
* *Please do not open GitHub Issues for commercial licensing discussions. But feel free to contact me via Discord or Email*

---

<div align="center">

**Author:** [GnollStack](https://github.com/GnollStack)

[Back to Top](#squad-combat-initiative)

</div>
