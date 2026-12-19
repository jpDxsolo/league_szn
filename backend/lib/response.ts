import { APIGatewayProxyResult } from 'aws-lambda';

const headers = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': process.env.ALLOWED_ORIGIN || 'https://leagueszn.jpdxsolo.com',
  'Access-Control-Allow-Credentials': true,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
};

export const success = (data: any): APIGatewayProxyResult => {
  return {
    statusCode: 200,
    headers,
    body: JSON.stringify(data),
  };
};

export const created = (data: any): APIGatewayProxyResult => {
  return {
    statusCode: 201,
    headers,
    body: JSON.stringify(data),
  };
};

export const error = (statusCode: number, message: string): APIGatewayProxyResult => {
  return {
    statusCode,
    headers,
    body: JSON.stringify({ message }),
  };
};

export type RefusalCode = 'SIGNUP_BLOCKED' | 'PLAYER_DEACTIVATED' | 'PLAYER_UNAVAILABLE'
  | 'ALREADY_DEACTIVATED' | 'NOT_DEACTIVATED' | 'STAFF_PROTECTED' | 'DISCIPLINE_CONFLICT' | 'STRIKE_NOT_ACTIVE'
  | 'DISCIPLINE_ACTIVE' | 'PSN_ID_UNAVAILABLE' | 'PSN_ID_LOCKED'
  // INJ-06
  | 'PLAYER_INJURED'
  // CTR-01: the offer is a counter waiting on the GM, not the player.
  | 'AWAITING_GM'
  // CTR-02: why a player's counter offer was refused.
  | 'NOT_AWAITING_YOU' | 'ROUND_LIMIT' | 'NO_CHANGE' | 'EXPIRED'
  // CTR-03: a GM tried to answer an offer that is waiting on the player.
  | 'AWAITING_PLAYER';

/** Machine-readable details a refusal can carry beside its code. */
export interface RefusalExtra {
  blockedUntil?: string;
  /** INJ-06: the injured player and when they are back. */
  playerId?: string;
  returnsAt?: string;
}

/** A refusal the frontend can translate by `code`. `message` stays English. */
export const refused = (
  statusCode: number,
  code: RefusalCode,
  message: string,
  extra?: RefusalExtra,
): APIGatewayProxyResult => {
  return {
    statusCode,
    headers,
    body: JSON.stringify({
      message,
      code,
      ...(extra?.blockedUntil !== undefined ? { blockedUntil: extra.blockedUntil } : {}),
      ...(extra?.playerId !== undefined ? { playerId: extra.playerId } : {}),
      ...(extra?.returnsAt !== undefined ? { returnsAt: extra.returnsAt } : {}),
    }),
  };
};

export const badRequest = (message: string): APIGatewayProxyResult => {
  return error(400, message);
};

export const notFound = (message: string = 'Resource not found'): APIGatewayProxyResult => {
  return error(404, message);
};

export const serverError = (message: string = 'Internal server error'): APIGatewayProxyResult => {
  return error(500, message);
};

export const unauthorized = (message: string = 'Unauthorized'): APIGatewayProxyResult => {
  return error(401, message);
};

export const forbidden = (message: string = 'Forbidden'): APIGatewayProxyResult => {
  return error(403, message);
};

export const conflict = (message: string = 'Conflict'): APIGatewayProxyResult => {
  return error(409, message);
};

/**
 * An error response that carries machine-readable fields next to `message`,
 * for a caller that has to act on the details (e.g. show which record clashed).
 * `message` always wins over a `message` key in `details`.
 */
export const errorWithDetails = (
  statusCode: number,
  message: string,
  details: Record<string, unknown>,
): APIGatewayProxyResult => {
  return {
    statusCode,
    headers,
    body: JSON.stringify({ ...details, message }),
  };
};

export const noContent = (): APIGatewayProxyResult => {
  return {
    statusCode: 204,
    headers,
    body: '',
  };
};

export const methodNotAllowed = (message: string = 'Method Not Allowed'): APIGatewayProxyResult => {
  return error(405, message);
};
