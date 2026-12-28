import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";

const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const names=["carousel-stacks","encounter-teardown","morale-single-effect"];
function fixture(name) {
  const spec=JSON.parse(readFileSync(new URL("./scenarios/"+name+".json",import.meta.url)));
  const docs=new Map(),writes=[],removed=[];
  let capture;
  const Hooks={on(event,cb){assert.equal(event,"createChatMessage");capture=cb;return 1;},
    off(event,id){assert.equal(event,"createChatMessage");assert.equal(id,1);capture=null;}};
  const ChatMessage={async deleteDocuments(ids){for(const id of ids){removed.push(id);docs.delete(id);}}};
  const messages={map:f=>[...docs.values()].map(f),has:id=>docs.has(id),get:id=>docs.get(id)};
  const api={diagnostics:{getMutationAvailability:()=>({available:true}),actions:{
    async cleanupFixtures({confirmMutation,runId}){assert.equal(confirmMutation,true);writes.push(runId);return {success:true,remainingFixtures:{tokens:0}};}
  }}};
  const local={},game={user:{role:4,active:true,id:"gm"},world:{id:"w"},paused:true,modules:new Map([[spec.module,{api}]]),messages};
  const canvas={scene:{id:"s",tokens:new Map()},ready:true};
  const invoke=(step,args={})=>new AsyncFunction("game","canvas","Hooks","ChatMessage","globalThis","foundry","args",step.evaluate.code)(
    game,canvas,Hooks,ChatMessage,local,{utils:{randomID:()=>"random"}},args);
  function add(id,content="unrelated",user="gm") {
    const msg={id,author:{id:user},content,toObject(){return {id,content:this.content}}};
    docs.set(id,msg);capture?.(msg);return msg;
  }
  return {spec,game,invoke,local,add,removed,writes};
}

for(const name of names) {
  test(name+" preserves unrelated, older and other-author messages",async()=>{
    const {spec,invoke,add,removed,writes}=fixture(name);
    for(const step of [...spec.steps,...spec.cleanup])if(step.evaluate)new AsyncFunction("args",step.evaluate.code);
    assert.ok(spec.expectCleanup.some(c=>c.absent?.type==="ChatMessage"));
    const label="SCI-MCP-FIXTURE sci-random ";
    add("original",label+"existing");
    const saved=await invoke(spec.steps[0]);
    add("someone",label+"notice","other");
    add("gm");
    add("similar","SCI-MCP-FIXTURE sci-random2 text");
    add("ours",label+"Large");
    assert.equal((await invoke(spec.cleanup[0],saved)).ok,true);
    assert.deepEqual(removed,["ours"]);
    assert.deepEqual(writes,[saved.runId]);
  });
  test(name+" refuses a busy or misidentified run and retains edited chat",async()=>{
    const {spec,invoke,add,removed,local,writes}=fixture(name);
    const saved=await invoke(spec.steps[0]);
    const entry=add("changed","SCI-MCP-FIXTURE sci-random Large");
    entry.content="changed";
    local.__sciAcceptanceRun.pending=true;
    await assert.rejects(invoke(spec.cleanup[0],saved),/identity/);
    local.__sciAcceptanceRun.pending=false;
    await assert.rejects(invoke(spec.cleanup[0],{runId:"other"}),/identity/);
    assert.deepEqual(writes,[]);
    assert.equal((await invoke(spec.cleanup[0],saved)).ok,false);
    assert.deepEqual(removed,[]);
  });
}

test("tracker cleanup preserves unmarked chat mentioning the run and refuses edits since capture",async()=>{
  const spec=JSON.parse(readFileSync(new URL("./scenarios/tracker-member-controls.json",import.meta.url)));
  const cleanup=new AsyncFunction("game","canvas","ChatMessage","globalThis","args",spec.cleanup[0].evaluate.code);
  const runId="scenario-tracker-example",owned=new Map(),local={__sciTrackerMessageRecords:new Map([[runId,owned]])};
  const note={id:"note",author:{isSelf:true},content:"GM note "+runId,toObject(){return {_id:this.id,content:this.content}}};
  const messages=[note];
  messages.get=id=>messages.find(m=>m.id===id);
  messages.has=id=>!!messages.get(id);
  const game={world:{id:"w"},messages,combats:[],actors:[],modules:new Map([[spec.module,{api:{diagnostics:{actions:{
    async cleanupFixtures(){return {success:true,remainingFixtures:{tokens:0}};}
  }}}}]])};
  const args={fixture:{runId,worldId:"w",sceneId:"s",existingMessages:[]}};
  const call=()=>cleanup(game,{scene:{id:"s",tokens:[]}}, {deleteDocuments:()=>assert.fail("unrelated message")},local,args);
  owned.set(note.id,JSON.stringify(note.toObject()));
  note.content+=" changed";
  await assert.rejects(call(),/Edited/);
  owned.clear();
  assert.ok((await call()).ok);
});
