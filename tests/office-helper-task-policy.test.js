import test from 'node:test';
import assert from 'node:assert/strict';
import {helperTaskPolicy} from '../apps/desktop/office-helper-task-policy.js';

test('helper task policy maps only explicit activity and zone evidence',()=>{
 const cases=[
  [{activity:'reading',zone:'library'},['research','library','fileFolder',true]],
  [{activity:'research',zone:'development'},['research','library','fileFolder',true]],
  [{activity:'search'},['research','library','fileFolder',true]],
  [{activity:'doc'},['research','library','fileFolder',true]],
  [{activity:'file-read'},['research','library','fileFolder',true]],
  [{activity:'terminal'},['terminal','server','briefcase',true]],
  [{activity:'tool'},['neutral',null,null,false]],
  [{activity:'tool',zone:'server'},['terminal','server','briefcase',true]],
  [{activity:'none',zone:'server'},['terminal','server','briefcase',true]],
  [{activity:'coding',zone:'development'},['coding','development','briefcase',false]],
  [{activity:'edit'},['coding','development','briefcase',false]],
  [{activity:'debug'},['coding','development','briefcase',false]],
  [{},['neutral',null,null,false]]
 ];
 for(const [agent,[visualTask,targetZone,entryProp,roundTrip]] of cases){const policy=helperTaskPolicy(agent);assert.deepEqual([policy.visualTask,policy.targetZone,policy.entryProp,policy.roundTrip],[visualTask,targetZone,entryProp,roundTrip]);}
});

test('explicit coding at a parent workspace is not reclassified as terminal work',()=>{
 for(const zone of ['library','development','server']){const p=helperTaskPolicy({activity:'coding',zone});assert.equal(p.visualTask,'coding');assert.equal(p.targetZone,zone);assert.equal(p.roundTrip,false)}
});
