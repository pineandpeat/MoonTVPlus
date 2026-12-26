// Jest 27's node environment predates the Fetch and Web Streams globals.
import {
  Headers,
  Request,
  Response,
} from 'next/dist/compiled/@edge-runtime/primitives';
import * as streams from 'stream/web';
import { TextDecoder, TextEncoder } from 'util';

Object.assign(global, streams, {
  TextDecoder,
  TextEncoder,
  Headers,
  Request,
  Response,
});
