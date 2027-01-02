=== greet ===
{ flag("met_pip"):
    "You came back! Got anything to eat?"
- else:
    A small girl in a coat three sizes too big hops off an upturned crate. "You're new. You came on the Skua. I'm Pip, I'm from [[aumen]], and I know everything that happens here. Ask me."
    ~ setFlag("met_pip", true)
}
-> END

=== topic_name ===
"Pip. It's short for something but I'm not telling."
-> END

=== topic_job ===
"I watch. The grown-ups are all busy being sad, so somebody has to."
-> END

=== topic_aumen ===
"Our sky went wobbly. Papa says the stars were in the wrong places. So we came here, and now it's cold instead."
-> END

=== topic_stranger ===
"The grey lady? She came on the night ferry, once, and went up to the [[vault]] with the big guard. She had a bag that glowed. He let her in." She puts her hands on her hips. "He's not supposed to let anyone in. I know that."
~ setFlag("w_pip", true)
~ learn("ketter")
~ learn("lady")
-> END

=== topic_lady ===
-> topic_stranger

=== topic_vault ===
"The big door behind the guild. The guard's called [[ketter]]. He's grumpy."
-> END

=== topic_ketter ===
"He let the grey lady in. He's grumpy AND a liar."
-> END

=== topic_bye ===
"Bye! Bring food!"
-> END
