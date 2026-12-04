function pi-bedrock --description 'Run pi on Amazon Bedrock with the personal AWS profile'
    # pi's bundled Bedrock client reads the `aws login` session cache, so the
    # profile alone selects the account; the model pins Tokyo through its baseUrl.
    set -lx AWS_PROFILE personal
    # Ride out a transient Bedrock throttle inside the SDK instead of pi's one-minute backoff.
    set -lx AWS_RETRY_MODE adaptive
    set -lx AWS_MAX_ATTEMPTS 8
    if not command aws sts get-caller-identity --profile $AWS_PROFILE >/dev/null 2>&1
        echo "pi-bedrock: AWS credentials for '$AWS_PROFILE' are missing or expired." >&2
        echo "  refresh with: aws login --profile $AWS_PROFILE" >&2
        return 1
    end
    if contains -- --model $argv
        pi $argv
    else
        pi --model amazon-bedrock/global.amazon.ergo-1.0 $argv
    end
end
