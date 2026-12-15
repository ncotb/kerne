# @ncotb/cad-kinematics

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Rigid motions: the exponential and logarithm maps of SO(3) and SE(3), and screw (Chasles) interpolation between poses.

**API reference:** [@ncotb/cad-kinematics](https://ncotb.github.io/kerne/api/modules/_ncotb_cad-kinematics.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [Usage](#usage)
* [More](#more)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/cad-kinematics
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

None.

## Usage

Rigid motions in 3D, with no dependencies (`src/index.ts`): the exponential and logarithm maps of SO(3) (rotations) and SE(3) (rotations with translations), and the screw motion between two poses. By Chasles' theorem, any rigid displacement is a rotation about some axis combined with a translation along that same axis; moving along that screw at an even pace interpolates between two poses, each point of a body travelling on a helix. The viewer's camera moves this way (`camera.ts`'s `screwCamera`: the turn of Look and fit's three steps).

| Function | What |
|---|---|
| `so3Exp(w)`, `so3Log(R)` | a rotation vector to a 3x3 rotation matrix and back (the angle in $[0, \pi]$) |
| `se3Exp({w, v})`, `se3Log(T)` | a twist to a 4x4 pose and back (the angle in $[0, \pi]$) |
| `multiply(a, b)`, `invertPose(T)`, `scaleTwist(t, s)` | 4x4 products, a rigid pose's inverse, a twist scaled |
| `screwMotion(from, to)` | the twist taking pose `from` to pose `to` in `from`'s own frame, and `at(s)`, the pose a fraction `s` of the way |
| `screwInterpolate(from, to, s)` | one such pose |
| `screwOf(twist)` | the screw's geometry: its angle, axis direction, the axis's point nearest the origin, its pitch and slide |

### Conventions

Matrices are `Float64Array`s in column-major order, as cad-scene's: the entry in row $r$ and column $c$ (both from 0) is at index `c * 3 + r` of a rotation's 9 numbers, 3x3, and at `c * 4 + r` of a pose's 16, 4x4, so each column's entries are consecutive. A pose holds a rotation $R$ and a translation $p$, its last row $0\ 0\ 0\ 1$:

$$
T = \begin{bmatrix} R & p \cr 0 & 1 \end{bmatrix}
$$

A rotation vector $\omega$ is the rotation's unit axis $\hat\omega$ scaled by its angle $\theta$ in radians, so $\theta = \lVert\omega\rVert$. A twist $\xi = (\omega, v)$ (`{w, v}`) is six numbers, an angular part $\omega$ and a linear part $v$, both already scaled by the angle. In brackets, $[\xi]$ is the same twist written as a 4x4 matrix, and $[\omega]_\times$ the rotation vector as a 3x3 one:

$$
[\xi] = \begin{bmatrix} [\omega]_\times & v \cr 0 & 0 \end{bmatrix}, \qquad [\omega]_\times = \begin{bmatrix} 0 & -\omega_z & \omega_y \cr \omega_z & 0 & -\omega_x \cr -\omega_y & \omega_x & 0 \end{bmatrix}
$$

The exponential acts on the matrix, so $\exp([\xi])$ is the pose the twist moves to. Scaling a twist by $s$ moves a fraction $s$ of the way, so the usual separate unit screw $\mathcal{S}$ and angle $\theta$ (exp of $[\mathcal{S}]\theta$) are one vector here. A pure translation has $\omega = 0$ and $v$ the whole translation.

The second matrix above is $\omega$'s cross-product matrix (times a vector $x$, it gives $\omega \times x$), which is skew-symmetric. Its inverse, written as a superscript $\vee$ ("vee"), takes a skew-symmetric matrix $K$ back to its vector, $K^\vee = (K_{32}, K_{13}, K_{21})$, so the cross-product matrix of $\omega$ gives back $\omega$. Some texts write it as an operator, $\mathrm{vee}(K)$; here it's the symbol.

### The exponential map

$$
R = \mathrm{so3Exp}(\omega), \qquad T = \begin{bmatrix} R & p \cr 0 & 1 \end{bmatrix} = \mathrm{se3Exp}(\xi) = \exp([\xi]):
$$

`so3Exp` takes a rotation vector $\omega \in \mathbb{R}^3$ to its rotation $R \in \mathrm{SO}(3)$, and `se3Exp` a twist $\xi = (\omega, v) \in \mathbb{R}^6$ to its rigid pose $T \in \mathrm{SE}(3)$. In code, $\omega$ is 3 numbers, $\xi$ is `{ w, v }` (`Twist`), and $R$ and $T$ are column-major `Float64Array`s (Conventions).

With $\theta = \lVert\omega\rVert$ and three coefficients

$$
a = \frac{\sin\theta}{\theta}, \qquad b = \frac{1 - \cos\theta}{\theta^2} = \frac{2\sin^2(\theta/2)}{\theta^2}, \qquad c = \frac{\theta - \sin\theta}{\theta^3},
$$

Rodrigues' formula gives the rotation and the left Jacobian of SO(3), $V$, the translation:

$$
R = I + a[\omega]_\times + b[\omega]_\times^2, \qquad p = V v, \qquad V = I + b[\omega]_\times + c[\omega]_\times^2 .
$$

`so3Exp` writes $R$ directly, using $[\omega]_\times^2 = \omega\omega^T - \theta^2 I$. `se3Exp` computes $p$ from cross products, $p = v + b\thinspace (\omega \times v) + c\thinspace \omega \times (\omega \times v)$, with no matrix built. These are the textbook formulas for a unit axis, rewritten for one scaled by $\theta$: the extra $\theta$ factors go into $a$, $b$ and $c$. For $\omega = 0$ they give $R = I$ and $p = v$ (the coefficients' limits are $1$, $1/2$, $1/6$), so a pure translation needs no special case.

### The logarithm

$$
\omega = \mathrm{so3Log}(R), \qquad \xi = (\omega, v) = \mathrm{se3Log}\left(\begin{bmatrix} R & p \cr 0 & 1 \end{bmatrix}\right):
$$

`so3Log` takes a rotation $R \in \mathrm{SO}(3)$ to its rotation vector $\omega \in \mathbb{R}^3$, the shortest turn ($\lVert\omega\rVert \in [0, \pi]$), and `se3Log` a rigid pose $T \in \mathrm{SE}(3)$ to its twist $\xi \in \mathbb{R}^6$, with $\exp([\xi]) = T$.

`so3Log(R)` finds $\omega$ with $\theta \in [0, \pi]$, the shortest turn. With

$$
\cos\theta = \frac{\mathrm{tr}\thinspace R - 1}{2}, \qquad s = \tfrac12 (R - R^T)^\vee = \tfrac12 \begin{bmatrix} R_{32} - R_{23} \cr R_{13} - R_{31} \cr R_{21} - R_{12} \end{bmatrix} = \sin\theta\thinspace \hat\omega,
$$

the angle is $\theta = \mathrm{atan2}(\lVert s\rVert, \cos\theta)$, which is well conditioned everywhere. The usual $\arccos$ loses about half the digits near $0$ and near $\pi$, where its slope is infinite.

- **Up to a right angle** ($\cos\theta > 0$): $\omega = (\theta / \sin\theta)\thinspace s$.
- **Past a right angle**, $s$ shrinks to nothing as $\theta \to \pi$ and stops saying the axis, so the axis comes from the symmetric part. Since $\tfrac12(R + R^T) = I + b[\omega]_\times^2 = I + (1 - \cos\theta)(\hat\omega\hat\omega^T - I)$, the matrix $M = \hat\omega\hat\omega^T = \bigl(\tfrac12(R + R^T) - I\bigr) / (1 - \cos\theta) + I$.

  Take the largest diagonal entry $M_{ii}$: $\hat\omega_i = \sqrt{M_{ii}}$, and $\hat\omega_j = M_{ij} / \hat\omega_i$ for the others. The axis's sign comes from $s$, which still says it short of $\pi$: negate if $\hat\omega \cdot s < 0$. Normalize, and $\omega = \theta\hat\omega$. The common shortcut $\sqrt{(R_{ii}+1)/2}$ is the same at exactly $\pi$; this form holds over the whole branch.

At exactly $\pi$, $s = 0$: $\omega$ and $-\omega$ are equally short, and which one comes back is unspecified. A rotation past $\pi$ comes back as the shorter turn the other way.

`se3Log(T)` takes $\omega$ from `so3Log`, then inverts $V$ to find $v = V^{-1}p$:

$$
V^{-1} = I - \tfrac12[\omega]_\times + d\thinspace [\omega]_\times^2, \qquad d = \frac{1}{\theta^2}\left(1 - \frac{\theta}{2}\cot\frac{\theta}{2}\right),
$$

again from cross products: $v = p - \tfrac12(\omega \times p) + d\thinspace \omega \times (\omega \times p)$. For $\omega = 0$ it gives $v = p$ ($d \to 1/12$).

### Screw motion between two poses

`screwMotion(from, to)` computes the relative pose in `from`'s own (body) frame and its twist,

$$
\xi = \log\left(T_{\mathrm{from}}^{-1} T_{\mathrm{to}}\right),
$$

once. Its `at(s)` gives

$$
T(s) = T_{\mathrm{from}} \exp(s\thinspace \xi),
$$

which is `from` at 0 and `to` at 1. Each step of the same size is the same motion in the moving frame, $T(s)^{-1}T(s + h) = \exp(h\xi)$, so the pace is even. Taking the twist in the world (spatial) frame instead, $\xi_s = \log(T_{\mathrm{to}}T_{\mathrm{from}}^{-1})$ with $T(s) = \exp(s\thinspace \xi_s)\thinspace T_{\mathrm{from}}$, traces the same path, since $\xi_s$ is $\xi$ carried over by $T_{\mathrm{from}}$. `invertPose` inverts a rigid pose by transposing its rotation ($R^T$, $-R^Tp$), so its rotation must be orthonormal.

The decoupled alternative turns by SLERP while the translation goes straight. That is the viewer's Look and fit, Simultaneous (`interpolateCamera`), not this package.

### The screw's geometry

`screwOf(twist)` gives the angle $\theta = \lVert\omega\rVert$, the axis direction $\hat\omega$, the slide along the axis $\hat\omega \cdot v$, the pitch (slide per radian) $h = \hat\omega \cdot v / \theta$, and the axis's point nearest the origin, $q = \omega \times v / \theta^2$. This holds because the screw about the line through $q$ along $\hat\omega$ with pitch $h$ has $v = -\omega \times q + h\theta\hat\omega$, so $\omega \times v = \theta^2 q_\perp$, where $q_\perp$ is $q$'s part perpendicular to the axis. Below an angle of $10^{-12}$ the twist counts as a pure translation: angle 0, direction $v/\lVert v\rVert$, pitch infinite, no point. A zero twist has direction 0 and pitch NaN.

### Near zero: every denominator

Each division in the exponential and logarithm either has a guard where its denominator can reach zero, or can't get small.

| Where | Denominator | Near zero |
|---|---|---|
| $a = \sin\theta/\theta$ | $\theta$ | series $1 - \theta^2/6$ below $10^{-6}$ |
| $b = (1-\cos\theta)/\theta^2$ | $\theta^2$ | series $\tfrac12 - \theta^2/24$ below $10^{-6}$; above, computed as $2\sin^2(\theta/2)/\theta^2$, which doesn't cancel |
| $c = (\theta - \sin\theta)/\theta^3$ | $\theta^3$ | series to $\theta^8$ below $0.1$ |
| `so3Log` up to a right angle, $\theta/\sin\theta$ | $\sin\theta$ | series $1 + \theta^2/6$ below $10^{-6}$ (in this branch $\sin\theta$ is small only near 0) |
| `so3Log` past a right angle, $M$ | $1 - \cos\theta$ | at least 1 there: no guard needed |
| `so3Log` past a right angle, $\hat\omega_j$ | $\hat\omega_i = \sqrt{M_{ii}}$ | the largest diagonal entry of $\hat\omega\hat\omega^T$ (they sum to 1) is at least $1/3$: no guard needed |
| $d$ in $V^{-1}$ | $\theta^2$, $\tan(\theta/2)$ | series to $\theta^6$ below $0.05$; $\theta \le \pi$, so $\tan(\theta/2)$ grows rather than vanishes |
| `screwOf`: $\hat\omega$, $h$, $q$ | $\theta$, $\theta^2$ | below $10^{-12}$ a pure translation; a zero twist direction 0, pitch NaN |

In the logarithm, a square root's argument made slightly negative by rounding is clamped to 0, and $\hat\omega$ is normalized after it's built.

For $a$, $b$, $c$, $d$ and $\theta/\sin\theta$, the series matter only at the very bottom of their ranges, where the closed forms would divide 0 by 0. Above that, the closed forms are as accurate as the series to within double precision, since each of these terms is multiplied by $\theta^2$ or $\theta^3$. Planted bugs that moved the thresholds changed nothing measurable. The guards are still needed: without them, $\theta = 0$ gives NaN. The thresholds for $c$ and $d$ are wider than accuracy needs, which costs nothing.

**A soft spot:** in `screwOf`, for angles just above the $10^{-12}$ cutoff, the axis point $q$ is about the translation divided by the angle. That is right (the axis of a tiny turn with a slide really is that far away), but ill-conditioned: a small change in the pose moves it a long way. Interpolation never uses `screwOf`; only callers that need the axis itself should watch for it.

### Tests

`test/kinematics.test.ts` checks exp against an independent matrix exponential: the Taylor series of the 4x4 twist matrix after scaling by $2^{-k}$, then squaring $k$ times, with no closed form and no special cases. It runs over angles from 0 to $\pi$, the series' switch points either side, and linear parts from $10^{-3}$ to $10^4$. It also checks:
- log against exp both ways (exp of log always, log of exp short of $\pi$), and turns past $\pi$;
- the axis past a right angle about each coordinate axis;
- the interpolation's ends, its even pace and its halves;
- a turn about a fixed point keeping it, and a translation going straight;
- `screwOf` recovering the axis, point, pitch and slide of known screws.

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_cad-kinematics.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`screwMotion`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-kinematics.screwMotion.html) takes two poses (4x4 `Float64Array`s) and returns the twist between them with `at(s)`, the pose a fraction `s` of the way; [`screwInterpolate`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-kinematics.screwInterpolate.html) gives one such pose. The rest are the maps they're built on ([`se3Exp`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-kinematics.se3Exp.html), [`se3Log`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-kinematics.se3Log.html), [`so3Exp`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-kinematics.so3Exp.html), [`so3Log`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-kinematics.so3Log.html)), pose and twist helpers ([`multiply`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-kinematics.multiply.html), [`invertPose`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-kinematics.invertPose.html), [`scaleTwist`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-kinematics.scaleTwist.html)), a screw's geometry ([`screwOf`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-kinematics.screwOf.html)) and the types they take ([`Twist`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-kinematics.Twist.html), [`Screw`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-kinematics.Screw.html)) ([Conventions](#conventions)).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-kinematics.
