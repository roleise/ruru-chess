import {describe,it,expect} from 'vitest';
import {z} from '../mcp/node_modules/zod/index.js';
import {compatibleToolInput} from '../mcp/tool-input.ts';
import contract from '../mcp/tool-input-contract.json' with {type:'json'};

describe('public MCP argument contract',()=>{
  it('advertises the 62 reference argument structures and segment extension and uses the public error format',()=>{
    expect(Object.keys(contract)).toHaveLength(63);
    expect(Object.keys(contract)).toEqual(expect.arrayContaining(['read_help','show_help','promote_transposition','set_board_markup']));
    expect(contract.setup_game.properties.otherBook.anyOf).toContainEqual({type:'null'});
    const schema=compatibleToolInput('get_games',z.object({sessionId:z.string().optional(),limit:z.number().int().min(1).max(100).optional(),offset:z.number().int().min(0).optional()}).strict())['~standard'];
    expect(schema.jsonSchema.input()).toEqual(contract.get_games);
    expect(schema.validate({limit:0}).value).toEqual({ok:false,message:'MCP error -32602: Input validation error: Invalid arguments for tool get_games: Number must be greater than or equal to 1 at limit'});
    expect(schema.validate({sessionId:null}).value).toEqual({ok:false,message:'MCP error -32602: Input validation error: Invalid arguments for tool get_games: Expected string, received null at sessionId'});
    expect(schema.validate({limit:5}).value).toEqual({ok:true,args:{limit:5}});
  });
  it('resolves shared player schemas and applies their documented defaults',()=>{
    const schema=compatibleToolInput('setup_game',z.object({white:z.unknown(),black:z.unknown(),timeSeconds:z.number(),incrementSeconds:z.number()}).passthrough())['~standard'];
    expect(schema.validate({white:'manual',black:{engine:'stockfish'}}).value).toEqual({ok:true,args:{white:'manual',black:{engine:'stockfish',useBook:true},timeSeconds:300,incrementSeconds:0}});
    expect(schema.validate({white:null}).value).toEqual({ok:false,message:'MCP error -32602: Input validation error: Invalid arguments for tool setup_game: Invalid input at white\nInvalid input at black'});
  });
  it('retains the domain limit for NAG values after schema validation',()=>{
    const schema=compatibleToolInput('set_nags',z.object({pathKey:z.string(),nags:z.array(z.number().int().min(0).max(255)).max(64)}))['~standard'];
    expect(schema.validate({pathKey:'1',nags:[256]}).value).toMatchObject({ok:false,message:expect.stringContaining('Ruru operation rejected')});
    expect(schema.validate({pathKey:'1',nags:[1,3]}).value).toEqual({ok:true,args:{pathKey:'1',nags:[1,3]}});
  });
});
