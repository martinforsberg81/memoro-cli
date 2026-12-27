section: Fixed

- **A lock somebody else keeps no longer ends the runner's loop.** One lane met it, the loop ended and cleared the
  lane files of the sessions the other lanes were in, and the next runner started the same goals again. The lane
  now asks again after a second; so does a disk admission the lock stopped, which slept ten minutes as if the
  disk were full. A session in the cloud that is still waited for is never ended to start another on its goal.
- **A session in the cloud gets the design and evidence files its order names.**
