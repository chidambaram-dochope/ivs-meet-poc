<?php
// Lives OUTSIDE the web root (/var/www/ivs-poc/config.php). Never commit real passwords.
return [
    'db' => [
        'host' => '127.0.0.1',
        'name' => 'ivspoc',
        'user' => 'ivsapp',
        'pass' => 'CHANGE_ME_DB_PASSWORD',
    ],
    'cookie_secure'      => true,  // set to false ONLY for the HTTP-only fallback (Appendix D of the manual)
    'aws_region'         => 'ap-south-1',
    'chat_ws'            => 'wss://edge.ivschat.ap-south-1.amazonaws.com',
    'ring_timeout'       => 30,   // seconds before an unanswered call becomes "missed"
    'online_window'      => 15,   // seconds since last heartbeat to count as online
    'chat_retention_min' => 30,   // chat stays available this long after the call ends
    'token_minutes'      => 60,   // lifetime of Stage and chat tokens
    'max_call_hours'     => 6,    // cron force-ends calls older than this
];
