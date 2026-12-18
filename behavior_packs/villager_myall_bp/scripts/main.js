import { world, system, ItemStack } from "@minecraft/server";

const FOLLOW_ITEM = "minecraft:emerald";
const HELPER_ID = "myall:villager_helper";
const TORCH = "minecraft:torch";
const WOOD_BLOCKS = new Set(["minecraft:oak_log", "minecraft:birch_log", "minecraft:spruce_log", "minecraft:jungle_log", "minecraft:acacia_log", "minecraft:dark_oak_log", "minecraft:mangrove_log"]);
const CROPS = new Set(["minecraft:wheat", "minecraft:carrots", "minecraft:potatoes", "minecraft:beetroot"]);
const FULL_GROWN = new Set(["minecraft:wheat", "minecraft:carrots", "minecraft:potatoes", "minecraft:beetroot"]);

const helpers = new Map(); // id -> { state, owner, task, target }

function hasItem(inv, itemId) {
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i);
    if (it && it.typeId === itemId) return true;
  }
  return false;
}

function addItem(inv, typeId, amount = 1) {
  for (let i = 0; i < inv.size; i++) {
    if (!inv.getItem(i)) { inv.setItem(i, new ItemStack(typeId, amount)); return true; }
  }
  return false;
}

// ---- Follow the player who last gave it an emerald ----
function findOwner(helper) {
  const rec = helpers.get(helper.id);
  if (rec && rec.owner) {
    const p = world.getAllPlayers().find(pl => pl.id === rec.owner);
    if (p) return p;
  }
  return undefined;
}

function tickHelper(helper) {
  if (!helper.isValid()) return;
  const inv = helper.getComponent("minecraft:inventory").container;
  const rec = helpers.get(helper.id) || { task: "idle" };
  helpers.set(helper.id, rec);
  const owner = findOwner(helper);

  // --- Follow owner ---
  if (owner) {
    const d = Math.sqrt((owner.location.x - helper.location.x) ** 2 + (owner.location.z - helper.location.z) ** 2);
    if (d > 4) {
      helper.teleport({
        x: owner.location.x + Math.random() * 4 - 2,
        y: owner.location.y,
        z: owner.location.z + Math.random() * 4 - 2
      }, { facingLocation: owner.location });
    }
  }

  // --- Light up dark nearby spots ---
  tryPlaceTorch(helper, inv);

  // --- Simple tasks: mine wood / harvest crops / gather food ---
  if (rec.task === "mine") mineNearby(helper, inv, WOOD_BLOCKS);
  if (rec.task === "farm") harvestCrops(helper, inv);
  if (rec.task === "gather") gatherFood(helper, inv);

  // --- Equip best held gear from its own inventory ---
  equipBest(helper, inv);
}

function tryPlaceTorch(helper, inv) {
  const dim = helper.dimension;
  const loc = helper.location;
  for (let dx = -4; dx <= 4; dx += 2) for (let dz = -4; dz <= 4; dz += 2) {
    const p = { x: Math.floor(loc.x) + dx, y: Math.floor(loc.y), z: Math.floor(loc.z) + dz };
    try {
      const block = dim.getBlock(p);
      const above = dim.getBlock({ x: p.x, y: p.y + 1, z: p.z });
      if (block && above && above.typeId === "minecraft:air" && block.typeId !== "minecraft:air") {
        if (hasItem(inv, TORCH)) {
          const torchInv = helper.getComponent("minecraft:inventory").container;
          for (let i = 0; i < torchInv.size; i++) {
            const t = torchInv.getItem(i);
            if (t && t.typeId === TORCH) {
              torchInv.setItem(i, new ItemStack(TORCH, t.amount - 1 > 0 ? t.amount - 1 : 0));
              above.setType("minecraft:torch");
              return;
            }
          }
        }
      }
    } catch (e) { /* block may be unloaded */ }
  }
}

function mineNearby(helper, inv, targets) {
  const dim = helper.dimension;
  const loc = helper.location;
  for (let dx = -5; dx <= 5; dx += 1) for (let dy = -2; dy <= 3; dy += 1) for (let dz = -5; dz <= 5; dz += 1) {
    const p = { x: Math.floor(loc.x) + dx, y: Math.floor(loc.y) + dy, z: Math.floor(loc.z) + dz };
    try {
      const b = dim.getBlock(p);
      if (b && targets.has(b.typeId)) {
        b.setPermutation(b.permutation.withTypeId("minecraft:air"));
        addItem(inv, b.typeId, 1);
        helper.teleport({ x: p.x + 0.5, y: p.y, z: p.z + 1.5 });
        return;
      }
    } catch (e) { /* unloaded */ }
  }
}

function harvestCrops(helper, inv) {
  const dim = helper.dimension;
  const loc = helper.location;
  for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) {
    const p = { x: Math.floor(loc.x) + dx, y: Math.floor(loc.y), z: Math.floor(loc.z) + dz };
    try {
      const b = dim.getBlock(p);
      if (b && CROPS.has(b.typeId)) {
        // Approximate "full grown": state "age" at max if it has it
        const age = b.permutation.getState("age");
        if (age === undefined || age >= 7) {
          b.setPermutation(b.permutation.withTypeId("minecraft:air"));
          addItem(inv, "minecraft:wheat", 1);
          addItem(inv, "minecraft:wheat_seeds", Math.random() < 0.5 ? 2 : 1);
        }
        return;
      }
    } catch (e) { /* unloaded */ }
  }
}

function gatherFood(helper, inv) {
  // Kill nearby passive animals for food
  const animals = helper.dimension.getEntities({
    location: helper.location,
    maxDistance: 12,
    families: ["animal"]
  });
  for (const a of animals) {
    if (a.typeId === HELPER_ID) continue;
    try { a.applyDamage(4); } catch (e) { }
    addItem(inv, "minecraft:cooked_beef", 1);
    return;
  }
}

function equipBest(helper, inv) {
  const eq = helper.getComponent("minecraft:equippable");
  if (!eq) return;
  // Sword with the highest known value in hand
  const swordTier = { "minecraft:wooden_sword": 1, "minecraft:stone_sword": 2, "minecraft:iron_sword": 3, "minecraft:diamond_sword": 4, "minecraft:netherite_sword": 5 };
  let best = null, bestVal = 0, bestSlot = -1;
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i);
    if (it && swordTier[it.typeId] && swordTier[it.typeId] > bestVal) { best = it; bestVal = swordTier[it.typeId]; bestSlot = i; }
  }
  if (best) {
    const cur = eq.getEquipment("Mainhand");
    if (!cur || !swordTier[cur.typeId] || swordTier[cur.typeId] < bestVal) {
      eq.setEquipment("Mainhand", best);
      inv.setItem(bestSlot, cur || undefined);
    }
  }
  // Armor: equip from inventory if slot empty
  const armorMap = {
    Head: ["minecraft:leather_helmet", "minecraft:iron_helmet", "minecraft:diamond_helmet", "minecraft:netherite_helmet"],
    Chest: ["minecraft:leather_chestplate", "minecraft:iron_chestplate", "minecraft:diamond_chestplate", "minecraft:netherite_chestplate"],
    Legs: ["minecraft:leather_leggings", "minecraft:iron_leggings", "minecraft:diamond_leggings", "minecraft:netherite_leggings"],
    Feet: ["minecraft:leather_boots", "minecraft:iron_boots", "minecraft:diamond_boots", "minecraft:netherite_boots"]
  };
  for (const [slot, list] of Object.entries(armorMap)) {
    try {
      if (!eq.getEquipment(slot)) {
        for (let i = 0; i < inv.size; i++) {
          const it = inv.getItem(i);
          if (it && list.includes(it.typeId)) {
            eq.setEquipment(slot, it);
            inv.setItem(i, undefined);
            break;
          }
        }
      }
    } catch (e) { }
  }
}

// ---- Event wiring ----
// Give an emerald -> become its helper (follow + tasks)
world.beforeEvents.playerInteractWithEntity.subscribe((ev) => {
  const player = ev.player;
  const target = ev.target;
  if (!target || target.typeId !== HELPER_ID) return;
  ev.cancel = true;
  system.run(() => {
    const held = player.getComponent("minecraft:inventory").container
      .getItem(player.selectedSlotIndex);
    if (held && held.typeId === FOLLOW_ITEM) {
      const inv = player.getComponent("minecraft:inventory").container;
      inv.setItem(player.selectedSlotIndex, held.amount > 1 ? new ItemStack(held.typeId, held.amount - 1) : undefined);
      helpers.set(target.id, { owner: player.id, task: "idle" });
      target.nameTag = "Villager MyAll";
      player.sendMessage("Villager MyAll will now follow you.");
    } else {
      const rec = helpers.get(target.id) || {};
      const cycle = ["idle", "mine", "farm", "gather"];
      const next = cycle[(cycle.indexOf(rec.task || "idle") + 1) % cycle.length];
      rec.task = next;
      helpers.set(target.id, rec);
      target.nameTag = "Villager MyAll (" + next + ")";
      player.sendMessage("Task set: " + next);
    }
  });
});

// Main tick loop, every 20 ticks (1 second)
system.runInterval(() => {
  try {
    const all = world.getEntities({ type: HELPER_ID });
    for (const h of all) tickHelper(h);
  } catch (e) { }
}, 20);
