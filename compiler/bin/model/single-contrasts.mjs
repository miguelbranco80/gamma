// All comparisons below start from one program's examples. Keep the
// command, the failure checks, both long views and the corpus audit on
// the same list. A missing example cannot supply a positive answer.
import {balanceContrast} from "./balance-contrast.mjs";
import {balanceContrastLines} from "./balance-contrast-text.mjs";
import {endpointContrast,endpointContrastLines} from "./endpoint-contrast.mjs";
import {claimContrast,claimContrastLines} from "./claim-contrast.mjs";
import {matchContrast,matchContrastLines} from "./match-contrast.mjs";
import {siblingContrast,siblingContrastLines} from "./sibling-contrast.mjs";
import {intervalContrast} from "./interval-contrast.mjs";
import {intervalContrastLines} from "./interval-contrast-text.mjs";
import {handleContrast,handleContrastLines} from "./handle-contrast.mjs";
import {stageContrast,stageContrastLines} from "./stage-contrast.mjs";
import {clockContrast} from "./clock-contrast.mjs";
import {clockContrastLines} from "./clock-contrast-text.mjs";
import {stopContrast} from "./stop-contrast.mjs";
import {stopContrastLines} from "./stop-contrast-text.mjs";
import {orderingContrast} from "./ordering-contrast.mjs";
import {orderingContrastLines} from "./ordering-contrast-text.mjs";
import {retryContrast} from "./retry-contrast.mjs";
import {retryContrastLines} from "./retry-contrast-text.mjs";

export const singleContrasts=[
  {key:"endpoint",check:endpointContrast,lines:endpointContrastLines},
  {key:"balance",check:balanceContrast,lines:balanceContrastLines},
  {key:"claim",check:claimContrast,lines:claimContrastLines},
  {key:"match",check:matchContrast,lines:matchContrastLines},
  {key:"sibling",check:siblingContrast,lines:siblingContrastLines},
  {key:"interval",check:intervalContrast,lines:intervalContrastLines},
  {key:"stage",check:stageContrast,lines:stageContrastLines},
  {key:"handle",check:handleContrast,lines:handleContrastLines,afterOwnership:true},
  {key:"retry",check:retryContrast,lines:retryContrastLines},
  {key:"stop",check:stopContrast,lines:stopContrastLines},
  {key:"ordering",check:orderingContrast,lines:orderingContrastLines},
  {key:"clock",check:clockContrast,lines:clockContrastLines,
    heading:"Fresh SQLite examples at the alarm · simulated clocks and services."},
];

export function contrastSections(e,digest) {
  const sections=[];
  for (const {key,lines,heading} of singleContrasts) {
    const examples=lines(e[key+"Contrast"],digest);
    if (examples.length) sections.push({heading,examples});
  }
  return sections;
}
