// When an edge end's run of asked spans continues a chain (part.cpp's chainSplit). Internal to tess-kerne.
#pragma once

namespace tesskerne {

/**
 * Whether a run `width` wide (in the edge's parameter, from its end) continues the chain of the last round's run at
 * that end, `last` wide: shrunk to at most three quarters of it. Refinement that halves the spans by the end each
 * round shrinks the run by about half; a run asked again at about its width (the same refusals, which splitting
 * didn't move) isn't a chain, and splitting it in one would only add points where they don't help.
 */
inline bool chainContinues(double width, double last) { return width <= 0.75 * last; }

}  // namespace tesskerne
