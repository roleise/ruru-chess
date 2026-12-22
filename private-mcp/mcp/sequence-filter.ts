import type {Game, GameNode} from '../src/core/game.ts';
import {compileMovePredicate} from './move-filter.ts';
import type {MatchedStep,TacticFacts,ReferenceScope} from './move-context.ts';

type Predicate = (node: GameNode, steps?:readonly MatchedStep[],facts?:TacticFacts) => boolean;

function compileStep(input: unknown, scope:ReferenceScope): Predicate {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid sequence step');
  const step = input as Record<string, unknown>;
  if (step.type !== 'anyOf') return compileMovePredicate(step,scope);
  if (Object.keys(step).some(key => !['type', 'moves'].includes(key)) ||
      !Array.isArray(step.moves) || !step.moves.length || step.moves.length > 200) {
    throw new Error('Invalid alternative sequence step');
  }
  const alternatives = step.moves.map(move=>compileMovePredicate(move,scope));
  return (node,steps,facts) => alternatives.some(matches => {
    const candidate:TacticFacts={};
    if(!matches(node,steps,candidate))return false;
    if(facts)Object.assign(facts,candidate);
    return true;
  });
}

export function compileSequenceBlock(input: unknown): (game: Game) => boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid sequence block');
  const block = input as Record<string, unknown>;
  const consecutive = block.type === 'consecutive';
  if (!consecutive && block.type !== 'sequence') throw new Error('Invalid sequence kind');
  if (Object.keys(block).some(key => !['type', 'moves', ...(consecutive ? ['color'] : [])].includes(key))) {
    throw new Error('Unsupported sequence option');
  }
  if (!Array.isArray(block.moves) || !block.moves.length || block.moves.length > 200) {
    throw new Error('Invalid move sequence length');
  }
  if (block.color !== undefined && block.color !== 'w' && block.color !== 'b') throw new Error('Invalid sequence color');
  const references = new Set<number>();
  const declared=(input:unknown):Set<string>=>{
    const step=input as Record<string,unknown>|null;
    if(!step||typeof step!=='object')return new Set();
    if(step.type==='anyOf'&&Array.isArray(step.moves))return new Set(step.moves.flatMap(move=>[...declared(move)]));
    const result=new Set<string>();
    if(step.fork)result.add('forkTargets');
    if((step.pin as {mode?:string}|undefined)?.mode==='creates')result.add('pinTarget');
    if(step.skewer){result.add('skewerFront');result.add('skewerBack');}
    return result;
  };
  const declarations=block.moves.map(declared);
  const predicates: Predicate[] = block.moves.map((move,index)=>compileStep(move,{index,references,declarations}));
  const color = block.color;
  if (references.size) return game => {
    // Preserve selected steps on each variation. Deduplicate histories by the
    // referenced move values, so irrelevant prior steps cannot multiply states.
    type History = readonly MatchedStep[];
    const key = (history:History) => [history.length,...[...references].filter(i=>i<history.length).map(i=>history[i].node.move+':'+history[i].node.parent?.fen+':'+JSON.stringify(history[i].facts))].join('|');
    const pending:Array<{node:GameNode; histories:Map<string,History>}>=[{node:game.root,histories:new Map()}];
    while (pending.length) {
      const {node,histories}=pending.pop()!;
      let next=histories;
      if (node.parent) {
        next=consecutive?new Map():new Map(histories);
        const canStart=!color||node.parent.fen.split(' ')[1]===color;
        const candidates=canStart?[[],...histories.values()]:histories.values();
        for(const history of candidates) {
          const facts:TacticFacts={};
          if (!predicates[history.length](node,history,facts)) continue;
          if (history.length+1===predicates.length) return true;
          const advanced=[...history,{node,facts}];
          next.set(key(advanced),advanced);
        }
      }
      for(const child of node.children)pending.push({node:child,histories:next});
    }
    return false;
  };
  return game => {
    // Each entry contains only progress from this parent line, so sibling variations
    // cannot satisfy different steps of the same sequence.
    const pending: Array<{node: GameNode; progress: Set<number>}> = [{node:game.root, progress:new Set()}];
    while (pending.length) {
      const {node, progress} = pending.pop()!;
      let next = progress;
      if (node.parent) {
        next = consecutive ? new Set() : new Set(progress);
        const canStart = !color || node.parent.fen.split(' ')[1] === color;
        for (const step of (canStart ? new Set([0,...progress]) : progress)) {
          if (predicates[step](node)) {
            if (step + 1 === predicates.length) return true;
            next.add(step+1);
          }
        }
      }
      for (const child of node.children) pending.push({node:child, progress:next});
    }
    return false;
  };
}
