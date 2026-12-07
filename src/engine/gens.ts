import {Dex} from '@pkmn/sim';
import {Generations} from '@pkmn/data';

// Backed by the sim's own Dex so the client and the calc share one copy of the data. Gen 9 Random Battle
// can include anything the sim knows about, so nothing is filtered.
export const gens = new Generations(Dex as never, () => true);
export const gen9 = gens.get(9);
