<?php
declare(strict_types=1);

use Aws\Sdk;

function aws_sdk(): Sdk
{
    static $sdk = null;
    if ($sdk === null) {
        // Credentials come from the EC2 instance role automatically.
        $sdk = new Sdk(['region' => cfg('aws_region'), 'version' => 'latest']);
    }
    return $sdk;
}

function ivs_rt()
{
    static $c = null;
    return $c ??= aws_sdk()->createClient('ivs-realtime');
}

function ivs_chat()
{
    static $c = null;
    return $c ??= aws_sdk()->createClient('ivschat');
}

/** Create an empty Stage for a call. Returns the stage ARN. */
function ivs_create_stage(string $name): string
{
    $res = ivs_rt()->createStage(['name' => $name]);
    return $res['stage']['arn'];
}

function ivs_delete_stage(string $arn): void
{
    ivs_rt()->deleteStage(['arn' => $arn]);
}

/** Participant token for the Stage. $userId must be unique per participant. */
function ivs_participant_token(string $stageArn, string $userId, string $displayName, bool $isScreen = false): string
{
    $res = ivs_rt()->createParticipantToken([
        'stageArn'     => $stageArn,
        'userId'       => $userId,
        'duration'     => (int)cfg('token_minutes'),
        'capabilities' => ['PUBLISH', 'SUBSCRIBE'],
        // Attributes are visible to every participant; the client uses them to tell cameras from screen shares.
        'attributes'   => ['displayName' => $displayName, 'uid' => $userId, 'screen' => $isScreen ? '1' : '0'],
    ]);
    return $res['participantToken']['token'];
}

/** Create a chat room for a call. Returns the room ARN. */
function chat_create_room(string $name): string
{
    $res = ivs_chat()->createRoom([
        'name'                        => $name,
        'maximumMessageLength'        => 500,
        'maximumMessageRatePerSecond' => 10,
    ]);
    return $res['arn'];
}

function chat_delete_room(string $arn): void
{
    ivs_chat()->deleteRoom(['identifier' => $arn]);
}

function chat_token(string $roomArn, string $userId, string $displayName): string
{
    $res = ivs_chat()->createChatToken([
        'roomIdentifier'           => $roomArn,
        'userId'                   => $userId,
        'capabilities'             => ['SEND_MESSAGE'],
        'sessionDurationInMinutes' => (int)cfg('token_minutes'),
        'attributes'               => ['displayName' => $displayName],
    ]);
    return $res['token'];
}
