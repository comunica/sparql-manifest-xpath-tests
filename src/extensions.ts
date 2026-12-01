import type { Expression } from '@traqula/rules-sparql-1-2';
import { RESULT_VARIABLE, astFactory, literalType, xsdLocalName } from './sparqlAst.ts';
import { CONSTRUCTOR_TYPES, INTEGRAL_TYPES, NUMERIC_TYPES, OPERAND_TYPES, numericResultType } from './xsd.ts';

/**
 * The SPARQL operators that accept any RDF term, as they only use its effective boolean value, or not its value at all.
 */
const ANY_TERM_OPERATORS = new Set([ '!', '&&', '||', 'if', 'bound', 'datatype', 'sameterm' ]);

/**
 * The SPARQL operators on numbers, of which the result datatype follows the numeric type promotion of XPath.
 */
const NUMERIC_OPERATORS = new Set([ '+', '-', '*', '/', 'uplus', 'uminus', 'abs', 'ceil', 'floor', 'round' ]);

/**
 * The datatypes of the results of the other SPARQL operators, by operator, to find the datatypes beyond SPARQL
 * that an operator produces rather than a literal or constructor function.
 * @example
 *   In fn-timezone-from-dateTimealt-1, `BIND(TIMEZONE(...) AS ?result) FILTER(sameTerm(xsd:string(?result), "-PT5H"))`
 *   needs xsd:string on xsd:dayTimeDuration, which the spec does not require, and thus this is an extension.
 */
const RESULT_TYPES: Record<string, string> = {
  ...Object.fromEntries([
    '!',
    '&&',
    '||',
    '=',
    '!=',
    '<',
    '<=',
    '>',
    '>=',
    'bound',
    'sameterm',
    'strstarts',
    'strends',
    'contains',
    'regex',
  ].map(operator => [ operator, 'boolean' ])),
  ...Object.fromEntries([ 'strlen', 'year', 'month', 'day', 'hours', 'minutes' ]
    .map(operator => [ operator, 'integer' ])),
  ...Object.fromEntries([ 'substr', 'ucase', 'lcase', 'strbefore', 'strafter', 'encode_for_uri', 'concat', 'replace' ]
    .map(operator => [ operator, 'string' ])),
  seconds: 'decimal',
  timezone: 'dayTimeDuration',
};

/**
 * Something that the query of a test needs beyond what SPARQL defines.
 */
export interface Extension {
  /**
   * What the query needs, such as "ABS on xsd:date".
   */
  description: string;
  /**
   * Whether SPARQL requires a type error for it, so that a conforming engine fails the test.
   */
  contradictsSparql: boolean;
}

/**
 * Determine the XSD datatype of a SPARQL expression, as far as it is known statically,
 * and collect what it needs beyond SPARQL. It never changes the query itself.
 * @param expression The SPARQL expression.
 * @param resultType The XSD datatype of ?result, if known.
 * @param extensions Whether each extension contradicts SPARQL, by description, to which this expression's are added.
 * @returns The local name of the XSD datatype, or undefined if it is not known.
 */
function datatype(
  expression: Expression,
  resultType: string | undefined,
  extensions: Map<string, boolean>,
): string | undefined {
  if (astFactory.isTermLiteral(expression)) {
    return literalType(expression);
  }
  if (astFactory.isTermVariable(expression)) {
    return expression.value === RESULT_VARIABLE ? resultType : undefined;
  }

  const isFunctionCall = astFactory.isExpressionFunctionCall(expression);
  if (!isFunctionCall && !astFactory.isExpressionOperator(expression)) {
    return undefined;
  }

  const types = expression.args.map(arg => datatype(arg, resultType, extensions));
  if (isFunctionCall) {
    const constructorType = xsdLocalName(expression.function)!;
    addOperandExtensions(`xsd:${constructorType}`, types, extensions);
    if (!CONSTRUCTOR_TYPES.has(constructorType)) {
      extensions.set(`the constructor function xsd:${constructorType}`, false);
    }
    return constructorType;
  }

  const { operator } = expression;
  if (ANY_TERM_OPERATORS.has(operator)) {
    return operator === 'if' && types[1] === types[2] ? types[1] : RESULT_TYPES[operator];
  }
  const name = operator.toUpperCase();
  addOperandExtensions(name, types, extensions);

  if (NUMERIC_OPERATORS.has(operator)) {
    if (types.includes('dateTime')) {
      extensions.set(`${name} on xsd:dateTime`, false);
    }
    if (types.every((type): type is string => type !== undefined && NUMERIC_TYPES.has(type))) {
      return numericResultType(operator, types);
    }
    return undefined;
  }
  // Unlike datatypes beyond SPARQL, which engines may support, these are SPARQL numerics that SUBSTR's signature
  // excludes, so a conforming engine raises a type error
  if (operator === 'substr' && types.slice(1).some(type => type !== undefined && !INTEGRAL_TYPES.has(type))) {
    extensions.set('SUBSTR with a position or length that is not an xsd:integer', true);
  }
  return RESULT_TYPES[operator];
}

/**
 * Collect an extension for each operand of a function or operator with a datatype that SPARQL does not define.
 * @param name The name of the function or operator, as in the description.
 * @param types The local names of the XSD datatypes of the operands, if known.
 * @param extensions Whether each extension contradicts SPARQL, by description, to which the operands' are added.
 */
function addOperandExtensions(name: string, types: (string | undefined)[], extensions: Map<string, boolean>): void {
  for (const type of types) {
    if (type !== undefined && !OPERAND_TYPES.has(type)) {
      extensions.set(`${name} on xsd:${type}`, false);
    }
  }
}

/**
 * Determine what the query of a test needs beyond SPARQL, such as a datatype that is not a SPARQL operand datatype,
 * or a function or operator on arguments that SPARQL does not define it for.
 * @param expression The SPARQL expression that is bound to ?result.
 * @param assertion The SPARQL expression of the assertion over ?result.
 * @returns The extensions, which are empty if the query only needs what SPARQL defines.
 */
export function findExtensions(expression: Expression, assertion: Expression): Extension[] {
  const extensions = new Map<string, boolean>();
  datatype(assertion, datatype(expression, undefined, extensions), extensions);
  return [ ...extensions ].map(([ description, contradictsSparql ]) => ({ description, contradictsSparql }));
}
