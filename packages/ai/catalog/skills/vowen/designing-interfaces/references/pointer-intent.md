# Pointer Trajectory as UI Feedback

Pointer speed and direction can help an interface anticipate which nearby
control a person is moving toward. Use that signal to reduce delay: prefetch a
destination, prepare its content, or keep a submenu open while the pointer
travels toward it.

Prediction may prepare an action, but it must not perform one. Wait for the
actual click or keyboard command before navigating, submitting, selecting, or
changing data. Keep targets usable by touch and keyboard, and let users cancel
or change direction without fighting the prediction.

Use trajectory prediction only when it improves a measured interaction, such
as a slow destination or a spatial menu. Check false predictions, canceled
movements, and keyboard behavior alongside the time saved. Skip it when the
interface responds immediately or when prediction would make the target feel
like it moved.
