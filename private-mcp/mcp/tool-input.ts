import {z as publicZod, type ZodTypeAny} from 'zod/v3';
import contracts from './tool-input-contract.json' with {type:'json'};

type JsonSchema = {
  type?: 'object'|'array'|'string'|'boolean'|'number'|'integer'|'null';
  properties?: Record<string,JsonSchema>;
  required?: string[];
  additionalProperties?: boolean|JsonSchema;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  $ref?: string;
  enum?: string[];
  const?: string;
  default?: unknown;
  pattern?: string;
  minLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
};

// The public interface uses the same draft-07 argument contract as the
// reference. Resource limits and domain checks remain separate, as errors
// that may occur while performing a syntactically valid request.
function compile(schema:JsonSchema, root:JsonSchema):ZodTypeAny {
  if(schema.$ref){
    const target=schema.$ref.slice(2).split('/').reduce<unknown>((node,key)=>(node as Record<string,unknown>)[key.replaceAll('~1','/').replaceAll('~0','~')],root);
    return compile(target as JsonSchema,root);
  }
  if(schema.anyOf)return publicZod.union(schema.anyOf.map(option=>compile(option,root)) as [ZodTypeAny,ZodTypeAny,...ZodTypeAny[]]);
  if(schema.const!==undefined)return publicZod.literal(schema.const);
  if(schema.enum)return publicZod.enum(schema.enum as [string,...string[]]);
  if(schema.type==='null')return publicZod.null();
  if(schema.type==='string'){
    let value=publicZod.string();
    if(schema.minLength!==undefined)value=value.min(schema.minLength);
    if(schema.pattern)value=value.regex(new RegExp(schema.pattern));
    return value;
  }
  if(schema.type==='boolean')return publicZod.boolean();
  if(schema.type==='number'||schema.type==='integer'){
    let number=publicZod.number();
    if(schema.type==='integer')number=number.int();
    if(schema.minimum!==undefined)number=number.min(schema.minimum);
    if(schema.maximum!==undefined)number=number.max(schema.maximum);
    if(schema.exclusiveMinimum!==undefined)number=number.gt(schema.exclusiveMinimum);
    return number;
  }
  if(schema.type==='array')return publicZod.array(compile(schema.items??{},root));
  if(schema.type==='object'){
    if(!schema.properties&&typeof schema.additionalProperties==='object')return publicZod.record(compile(schema.additionalProperties,root));
    const properties:Record<string,ZodTypeAny>={};
    for(const [name,property] of Object.entries(schema.properties??{})){
      let field=compile(property,root);
      if(property.default!==undefined)field=field.default(property.default);
      else if(!schema.required?.includes(name))field=field.optional();
      properties[name]=field;
    }
    const object=publicZod.object(properties);
    return schema.additionalProperties===false?object.strict():object;
  }
  return publicZod.unknown();
}

export type ParsedInput={ok:true;args:unknown}|{ok:false;message:string};
export function validateDirectInput(schema: JsonSchema, args: unknown) {
  const parsed = compile({ ...schema, additionalProperties: false }, schema).safeParse(args);
  if (!parsed.success) throw Error(parsed.error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join('\n'));
}
type OperationalParser={safeParse(value:unknown):{success:true;data:unknown}|{success:false;error:{issues:readonly {path:readonly PropertyKey[];message:string}[]}}};
export function compatibleToolInput(name:string, operational:OperationalParser) {
  const definition=(contracts as Record<string,JsonSchema>)[name];
  if(!definition)throw new Error(`Missing MCP input contract for ${name}`);
  const validator=compile(definition,definition);
  return {
    '~standard':{
      version:1 as const,vendor:'ruru-mcp',
      jsonSchema:{input:()=>definition,output:()=>definition},
      validate(value:unknown):{value:ParsedInput}{
        const parsed=validator.safeParse(value??{});
        if(!parsed.success){
          const detail=parsed.error.issues.map(issue=>`${issue.message}${issue.path.length?` at ${issue.path.join('.')}`:''}`).join('\n');
          return {value:{ok:false,message:`MCP error -32602: Input validation error: Invalid arguments for tool ${name}: ${detail}`}};
        }
        const checked=operational.safeParse(parsed.data);
        if(!checked.success){
          const detail=checked.error.issues.map(issue=>`${issue.path.join('.')}: ${issue.message}`).join('; ');
          return {value:{ok:false,message:JSON.stringify({error:`Ruru operation rejected: ${detail}`})}};
        }
        return {value:{ok:true,args:checked.data}};
      },
    },
  };
}
