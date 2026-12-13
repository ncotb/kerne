// The child process entry: the same worker as worker.node.ts's, over the IPC channel of a forked process
// (`serialization: 'advanced'`, so typed arrays cross as they are, copied: nothing is transferred between processes).

import { serve } from './serve.ts';

serve({ post: (msg) => void process.send!(msg), onMessage: (cb) => void process.on('message', cb) });
