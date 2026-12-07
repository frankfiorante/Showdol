import {Battle, Dex} from '@pkmn/sim';
import {FORMAT, type PlayerSetInfo} from './puzzle';

// Run at build time so the home screen can show the player's sets (stats, HP, PP, display names) without
// loading the sim.
export function playerSetInfo(packedTeam: string): PlayerSetInfo[] {
  const battle = new Battle({formatid: FORMAT as never, seed: 'sodium,00000000000000000000000000000000'});
  battle.setPlayer('p1', {name: 'Player', team: packedTeam});
  const side = battle.sides[0];
  return side.team.map(set => {
    const p = side.pokemon.find(mon => mon.set === set)!;
    const item = p.getItem().name;
    return {
      species: p.species.name,
      level: p.level,
      types: p.getTypes(),
      ability: Dex.abilities.get(p.ability).name,
      ...(item ? {item} : {}),
      teraType: p.teraType,
      maxhp: p.maxhp,
      stats: {...p.storedStats},
      moves: p.moveSlots.map(m => ({name: m.move, type: Dex.moves.get(m.id).type, pp: m.maxpp})),
    };
  });
}
