// Jest 27's node environment predates the Fetch and Web Streams globals.
const { TextDecoder, TextEncoder } = require('util');
Object.assign(global, { TextDecoder, TextEncoder }, require('stream/web'));
const {
  Headers,
  Request,
  Response,
} = require('next/dist/compiled/@edge-runtime/primitives');
Object.assign(global, { Headers, Request, Response });
