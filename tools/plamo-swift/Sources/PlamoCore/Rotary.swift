import Foundation
import MLX

/// Rotary embedding for one attention flavour: mlx_lm's plamo3 uses plain RoPE, with theta 1e6
/// on the full-attention layers and 1e4 on the sliding ones. It ignores `rope_parameters`' yarn
/// scaling, so matching its output means ignoring it here too.
public final class Rotary {
    /// `log2(theta)`, the constant MLX's RoPE kernel takes.
    internal let logBase: MLXArray

    /// Builds the rotation constant for one flavour.
    public init(_ parameters: PlamoRopeParameters) {
        logBase = MLXArray(log2(parameters.ropeTheta))
    }
}
