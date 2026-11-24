import {asSchema20} from '../runtime-association/legacy.js';
import type { DatabaseSync } from 'node:sqlite';
/** Synthetic fixture only; never discard an actual retained receipt. */
export function asSchema19(db:DatabaseSync):void{
 if([21,22,23,24,25,26,27,28,29,30,31].includes(Number(db.prepare('PRAGMA user_version').get()?.user_version)))asSchema20(db);
 if(db.prepare('PRAGMA user_version').get()?.user_version!==20||db.prepare('SELECT COUNT(*) AS n FROM output_cleanup_receipts').get()?.n!==0)throw Error('Expected empty schema20 cleanup receipts');
 for(const name of ['cleanup_receipt_initial','cleanup_receipt_immutable','cleanup_receipt_retained'])db.exec('DROP TRIGGER '+name);
 db.exec('DROP TABLE output_cleanup_receipts; PRAGMA user_version=19;');
}
