const researchActivities=new Set(['reading','research','search','doc','docs','file-read']);
const serverActivities=new Set(['server','terminal','shell','exec','run_command','build','test']);
const codingActivities=new Set(['coding','edit','debug']);

const activityOf=agent=>String(agent?.activity||'').trim().toLowerCase();
const zoneOf=agent=>String(agent?.zone||'').trim().toLowerCase();

export function helperTaskPolicy(agent={}){
 const activity=activityOf(agent),zone=zoneOf(agent);
 if(researchActivities.has(activity))return {visualTask:'research',helperStage:'collecting',targetZone:'library',entryProp:'fileFolder',roundTrip:true};
 if(codingActivities.has(activity))return {visualTask:'coding',helperStage:'coding',targetZone:['library','development','server'].includes(zone)?zone:'development',entryProp:'briefcase',roundTrip:false};
 if(serverActivities.has(activity)||zone==='server')return {visualTask:'terminal',helperStage:'collecting',targetZone:'server',entryProp:'briefcase',roundTrip:true};
 return {visualTask:'neutral',helperStage:'waiting',targetZone:null,entryProp:null,roundTrip:false};
}
