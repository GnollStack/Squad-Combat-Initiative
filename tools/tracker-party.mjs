import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const compare = {
  "name": "Compare active encounter and turn order through the existing GM collector",
  "on": "gm",
  "evaluate": {
    "code": "const out=await game.modules.get(\"squad-combat-initiative\").api.diagnostics.actions.collectClientDiagnostics({includeDom:true,expectedNonGMClients:1,expectedGMClients:2,timeoutMs:3500});const peers=out.clientSnapshots??[],assertions=out.assertions??[];return {ok:out.success===true&&out.status===\"passed\"&&out.missingClients.length===0&&out.gmSnapshot.combat?.id===args.id&&peers.map(s=>s.user.role).sort().join()===\"1,3\"&&peers.every(s=>s.combat?.id===args.id&&s.combat.turnOrder.length===4)&&assertions.length>0&&assertions.every(a=>a.status===\"passed\"),status:out.status,assertions:assertions.length,roles:peers.map(p=>p.user.role),failed:assertions.filter(a=>a.status!==\"passed\").map(a=>a.name.split(\":\").at(-1))}",
    "args": {
      "id": {
        "$var": "stage.combatId"
      }
    },
    "path": "ok",
    "expect": {
      "equals": true
    }
  }
};
const assistant = {
  "name": "The assistant sees the same hidden squad as the GM",
  "on": "assistant",
  "evaluate": {
    "code": "const e=game.modules.get(\"squad-combat-initiative\").api.diagnostics.clientEvidence();return game.user.role===3&&e.success===true&&e.moduleState?.combat?.id===args.id&&e.moduleState.combat.groups.some(g=>g.id===args.group&&g.hidden===true&&g.memberCount===2);",
    "args": {
      "id": {
        "$var": "stage.combatId"
      },
      "group": {
        "$var": "stage.largeId"
      }
    },
    "expect": {
      "equals": true
    }
  }
};

// Extend the normal two-client test. Keep its ownership checks and teardown.
export function trackerParty() {
  const s = JSON.parse(readFileSync(new URL("../tests/scenarios/tracker-member-controls.json", import.meta.url),"utf8"));
  const index = s.steps.findIndex(step => step.name === "An ordinary player can see the encounter without manager fields");
  if (index < 0 || s.steps[1].evaluate.args.large !== 3 || s.steps[1].evaluate.args.loners !== 1)
    throw Error("Recheck the tracker fixture before comparing viewers.");
  s.name = "tracker-party-members";
  s.clients.push({as:"assistant",mode:"real-gpu",viewport:{width:1600,height:1000}});
  s.requires.roles.assistant = 3;
  for (const clientState of ["scene","camera","selection","targets"])
    s.expectCleanup.push({on:"assistant",clientState});
  s.steps.splice(index+1, 0, structuredClone(compare));
  s.steps.push(structuredClone(assistant));
  return s;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(trackerParty()));
