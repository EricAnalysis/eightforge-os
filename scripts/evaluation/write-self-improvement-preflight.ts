import { writeFileSync } from 'node:fs';
import { computeSelfImprovementPreflight } from '@/lib/evaluation/selfImprovement/selfImprovementPreflight';
const out = process.argv[process.argv.length - 1];
writeFileSync(out, JSON.stringify(computeSelfImprovementPreflight({}), null, 2) + '\n', 'utf8');
console.log('written', out);
