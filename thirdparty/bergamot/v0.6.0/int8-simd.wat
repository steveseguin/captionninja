;; Caption.Ninja, MPL 2.0. Optional kernels for Bergamot v0.6.0's Wasm fallback.
;; wat2wasm --enable-relaxed-simd int8-simd.wat -o int8-simd.wasm
(module
  (import "env" "memory" (memory 0))

  ;; Bergamot shifts activations into unsigned bytes. The CPU must multiply
  ;; signed weights by unsigned inputs and saturate each pair before summing.
  (func (export "compatible") (param $byte i32) (result i32)
    (i16x8.all_true
      (i16x8.eq
        (i16x8.relaxed_dot_i8x16_i7x16_s
          (v128.const i8x16 1 0 -1 0 127 127 -128 -128 1 -1 0 1 0 -1 1 1)
          (i8x16.splat (local.get $byte)))
        (v128.const i16x8 255 -255 32767 -32768 0 255 -255 510))))

  ;; Reduce four column accumulators into four output lanes.
  (func $reduce (param $a v128) (param $b v128) (param $c v128) (param $d v128) (result v128)
    (local $ab v128) (local $cd v128)
    (local.set $ab (i32x4.add
      (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $a) (local.get $b))
      (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $a) (local.get $b))))
    (local.set $cd (i32x4.add
      (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $c) (local.get $d))
      (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $c) (local.get $d))))
    (f32x4.convert_i32x4_s (i32x4.add
      (i8x16.shuffle 0 1 2 3 8 9 10 11 16 17 18 19 24 25 26 27 (local.get $ab) (local.get $cd))
      (i8x16.shuffle 4 5 6 7 12 13 14 15 20 21 22 23 28 29 30 31 (local.get $ab) (local.get $cd)))))

  (func $write (param $out i32) (param $bias i32) (param $scale v128) (param $low v128) (param $high v128)
    (local.set $low (f32x4.mul (local.get $low) (local.get $scale)))
    (local.set $high (f32x4.mul (local.get $high) (local.get $scale)))
    (if (local.get $bias) (then
      (local.set $low (f32x4.add (local.get $low) (v128.load (local.get $bias))))
      (local.set $high (f32x4.add (local.get $high) (v128.load offset=16 (local.get $bias))))))
    (v128.store (local.get $out) (local.get $low))
    (v128.store offset=16 (local.get $out) (local.get $high)))

  ;; Eight columns per block, 16 bytes per column. Keep the partial sums
  ;; in registers across the full width of a row.
  (func (export "multiply") (param $a i32) (param $sa f32) (param f32)
        (param $b i32) (param $sb f32) (param f32) (param $bias i32) (param $factor f32)
        (param $rows i32) (param $width i32) (param $cols i32) (param $out i32)
    (local $scale v128) (local $dest i32) (local $weights i32) (local $input i32)
    (local $left i32) (local $remaining i32) (local $r i32) (local $values v128)
    (local $s0 v128) (local $s1 v128) (local $s2 v128) (local $s3 v128)
    (local $s4 v128) (local $s5 v128) (local $s6 v128) (local $s7 v128)
    (local.set $scale (f32x4.splat (f32.div (local.get $factor) (f32.mul (local.get $sa) (local.get $sb)))))
    (local.set $remaining (local.get $cols))
    (loop $block
      (local.set $r (local.get $rows))
      (local.set $dest (local.get $out))
      (local.set $input (local.get $a))
      (loop $row
        (local.set $weights (local.get $b))
        (local.set $left (local.get $width))
        (local.set $s0 (v128.const i32x4 0 0 0 0))
        (local.set $s1 (v128.const i32x4 0 0 0 0))
        (local.set $s2 (v128.const i32x4 0 0 0 0))
        (local.set $s3 (v128.const i32x4 0 0 0 0))
        (local.set $s4 (v128.const i32x4 0 0 0 0))
        (local.set $s5 (v128.const i32x4 0 0 0 0))
        (local.set $s6 (v128.const i32x4 0 0 0 0))
        (local.set $s7 (v128.const i32x4 0 0 0 0))
        (loop $inner
          (local.set $values (v128.load (local.get $input)))
          (local.set $s0 (i32x4.add (local.get $s0) (i32x4.dot_i16x8_s
            (i16x8.relaxed_dot_i8x16_i7x16_s (v128.load offset=0 (local.get $weights)) (local.get $values))
            (v128.const i32x4 65537 65537 65537 65537))))
          (local.set $s1 (i32x4.add (local.get $s1) (i32x4.dot_i16x8_s
            (i16x8.relaxed_dot_i8x16_i7x16_s (v128.load offset=16 (local.get $weights)) (local.get $values))
            (v128.const i32x4 65537 65537 65537 65537))))
          (local.set $s2 (i32x4.add (local.get $s2) (i32x4.dot_i16x8_s
            (i16x8.relaxed_dot_i8x16_i7x16_s (v128.load offset=32 (local.get $weights)) (local.get $values))
            (v128.const i32x4 65537 65537 65537 65537))))
          (local.set $s3 (i32x4.add (local.get $s3) (i32x4.dot_i16x8_s
            (i16x8.relaxed_dot_i8x16_i7x16_s (v128.load offset=48 (local.get $weights)) (local.get $values))
            (v128.const i32x4 65537 65537 65537 65537))))
          (local.set $s4 (i32x4.add (local.get $s4) (i32x4.dot_i16x8_s
            (i16x8.relaxed_dot_i8x16_i7x16_s (v128.load offset=64 (local.get $weights)) (local.get $values))
            (v128.const i32x4 65537 65537 65537 65537))))
          (local.set $s5 (i32x4.add (local.get $s5) (i32x4.dot_i16x8_s
            (i16x8.relaxed_dot_i8x16_i7x16_s (v128.load offset=80 (local.get $weights)) (local.get $values))
            (v128.const i32x4 65537 65537 65537 65537))))
          (local.set $s6 (i32x4.add (local.get $s6) (i32x4.dot_i16x8_s
            (i16x8.relaxed_dot_i8x16_i7x16_s (v128.load offset=96 (local.get $weights)) (local.get $values))
            (v128.const i32x4 65537 65537 65537 65537))))
          (local.set $s7 (i32x4.add (local.get $s7) (i32x4.dot_i16x8_s
            (i16x8.relaxed_dot_i8x16_i7x16_s (v128.load offset=112 (local.get $weights)) (local.get $values))
            (v128.const i32x4 65537 65537 65537 65537))))
          (local.set $weights (i32.add (local.get $weights) (i32.const 128)))
          (local.set $input (i32.add (local.get $input) (i32.const 16)))
          (br_if $inner (local.tee $left (i32.sub (local.get $left) (i32.const 16)))))
        (call $write (local.get $dest) (local.get $bias) (local.get $scale)
          (call $reduce (local.get $s0) (local.get $s1) (local.get $s2) (local.get $s3))
          (call $reduce (local.get $s4) (local.get $s5) (local.get $s6) (local.get $s7)))
        (local.set $dest (i32.add (local.get $dest) (i32.shl (local.get $cols) (i32.const 2))))
        (br_if $row (local.tee $r (i32.sub (local.get $r) (i32.const 1)))))
      (local.set $b (local.get $weights))
      (local.set $bias (i32.add (local.get $bias) (i32.const 32)))
      (local.set $out (i32.add (local.get $out) (i32.const 32)))
      (br_if $block (local.tee $remaining (i32.sub (local.get $remaining) (i32.const 8))))))

  ;; Prepare the correction for shifted activations. Multiplying weights by
  ;; one gives the column sums without retaining any model memory.
  (func (export "prepareBias") (param $weights i32) (param $sa f32) (param f32)
        (param $sb f32) (param f32) (param $width i32) (param $cols i32) (param $bias i32) (param $out i32)
    (local $scale v128) (local $left i32) (local $ones v128)
    (local $s0 v128) (local $s1 v128) (local $s2 v128) (local $s3 v128)
    (local $s4 v128) (local $s5 v128) (local $s6 v128) (local $s7 v128)
    (local.set $scale (f32x4.splat (f32.div
      (f32.mul (f32.div (f32.const -127) (local.get $sa)) (f32.div (f32.const 127) (local.get $sb)))
      (f32.const 127))))
    (local.set $ones (i8x16.splat (i32.const 1)))
    (loop $block
      (local.set $left (local.get $width))
      (local.set $s0 (v128.const i32x4 0 0 0 0))
      (local.set $s1 (v128.const i32x4 0 0 0 0))
      (local.set $s2 (v128.const i32x4 0 0 0 0))
      (local.set $s3 (v128.const i32x4 0 0 0 0))
      (local.set $s4 (v128.const i32x4 0 0 0 0))
      (local.set $s5 (v128.const i32x4 0 0 0 0))
      (local.set $s6 (v128.const i32x4 0 0 0 0))
      (local.set $s7 (v128.const i32x4 0 0 0 0))
      (loop $inner
        (local.set $s0 (i32x4.relaxed_dot_i8x16_i7x16_add_s
          (v128.load offset=0 (local.get $weights)) (local.get $ones) (local.get $s0)))
        (local.set $s1 (i32x4.relaxed_dot_i8x16_i7x16_add_s
          (v128.load offset=16 (local.get $weights)) (local.get $ones) (local.get $s1)))
        (local.set $s2 (i32x4.relaxed_dot_i8x16_i7x16_add_s
          (v128.load offset=32 (local.get $weights)) (local.get $ones) (local.get $s2)))
        (local.set $s3 (i32x4.relaxed_dot_i8x16_i7x16_add_s
          (v128.load offset=48 (local.get $weights)) (local.get $ones) (local.get $s3)))
        (local.set $s4 (i32x4.relaxed_dot_i8x16_i7x16_add_s
          (v128.load offset=64 (local.get $weights)) (local.get $ones) (local.get $s4)))
        (local.set $s5 (i32x4.relaxed_dot_i8x16_i7x16_add_s
          (v128.load offset=80 (local.get $weights)) (local.get $ones) (local.get $s5)))
        (local.set $s6 (i32x4.relaxed_dot_i8x16_i7x16_add_s
          (v128.load offset=96 (local.get $weights)) (local.get $ones) (local.get $s6)))
        (local.set $s7 (i32x4.relaxed_dot_i8x16_i7x16_add_s
          (v128.load offset=112 (local.get $weights)) (local.get $ones) (local.get $s7)))
        (local.set $weights (i32.add (local.get $weights) (i32.const 128)))
        (br_if $inner (local.tee $left (i32.sub (local.get $left) (i32.const 16)))))
      (call $write (local.get $out) (local.get $bias) (local.get $scale)
        (call $reduce (local.get $s0) (local.get $s1) (local.get $s2) (local.get $s3))
        (call $reduce (local.get $s4) (local.get $s5) (local.get $s6) (local.get $s7)))
      (if (local.get $bias) (then (local.set $bias (i32.add (local.get $bias) (i32.const 32)))))
      (local.set $out (i32.add (local.get $out) (i32.const 32)))
      (br_if $block (local.tee $cols (i32.sub (local.get $cols) (i32.const 8))))))
)
