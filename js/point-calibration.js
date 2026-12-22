(function (global) {
  'use strict';
  const MF = global.MF = global.MF || {};
  MF.PointCalibration = {
    leftUpper:  { dx: 0.028, dy: -0.171, rx: 0.065, ry: 0.060, anchor: 'torso', joint: 'J.LW' },
    rightUpper: { dx: -0.028, dy: -0.171, rx: 0.065, ry: 0.060, anchor: 'torso', joint: 'J.RW' },
    leftSide:   { dx: 0.200, dy: -0.054, rx: 0.070, ry: 0.060, anchor: 'torso', joint: 'J.LW' },
    rightSide:  { dx: -0.185, dy: -0.054, rx: 0.070, ry: 0.060, anchor: 'torso', joint: 'J.RW' },
    bothLeftUp: { dx: 0.120, dy: -0.090, rx: 0.080, ry: 0.028, anchor: 'torso', joint: 'J.LW' },
    bothRightUp:{ dx: -0.120, dy: -0.090, rx: 0.080, ry: 0.028, anchor: 'torso', joint: 'J.RW' },
    leftFoot:   { dx: 0.021, dy: 0.170, rx: 0.065, ry: 0.055, anchor: 'torso', joint: 'J.LA' },
    rightFoot:  { dx: -0.021, dy: 0.170, rx: 0.065, ry: 0.055, anchor: 'torso', joint: 'J.RA' },
    lowCenter:  { dx: 0, dy: -0.094, rx: 0.075, ry: 0.070, anchor: 'ground', joint: 'hipMid' },
    highCenter: { dx: 0, dy: -0.572, rx: 0.075, ry: 0.060, anchor: 'ground', joint: 'NOSE' },
  };
})(this);