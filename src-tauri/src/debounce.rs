// Trailing-edge debounce on one helper thread.
//
// Window Moved/Resized events arrive ~125 times a second while dragging;
// spawning a sleeping thread per event (the old approach) worked but churned
// threads. Here a burst of calls keeps pushing one deadline forward, and a
// single waiter runs the latest action once things have been quiet for `delay`.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

type Action = Box<dyn FnOnce() + Send>;

#[derive(Default)]
struct State {
    deadline: Option<Instant>,
    action: Option<Action>,
    waiting: bool,
}

#[derive(Clone)]
pub struct Debouncer {
    delay: Duration,
    state: Arc<Mutex<State>>,
}

impl Debouncer {
    pub fn new(delay: Duration) -> Self {
        Self { delay, state: Arc::new(Mutex::new(State::default())) }
    }

    /// Run `action` once no call has come in for `delay`. Calls during the
    /// wait replace the action and move the deadline.
    pub fn call(&self, action: impl FnOnce() + Send + 'static) {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.deadline = Some(Instant::now() + self.delay);
        st.action = Some(Box::new(action));
        if st.waiting {
            return;
        }
        st.waiting = true;
        drop(st);

        let state = Arc::clone(&self.state);
        std::thread::spawn(move || loop {
            let next = {
                let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
                let now = Instant::now();
                match st.deadline {
                    Some(at) if at > now => Err(at - now),
                    _ => {
                        // quiet long enough. Hand off under the lock: a racing
                        // call either moved the deadline before this (we keep
                        // waiting) or sees `waiting == false` and starts anew.
                        st.deadline = None;
                        st.waiting = false;
                        Ok(st.action.take())
                    }
                }
            };
            match next {
                Err(wait) => std::thread::sleep(wait),
                Ok(action) => {
                    if let Some(action) = action {
                        action();
                    }
                    return;
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn a_burst_runs_the_last_action_once_after_it_settles() {
        let d = Debouncer::new(Duration::from_millis(40));
        let runs = Arc::new(AtomicUsize::new(0));
        let last = Arc::new(Mutex::new(0));
        for i in 1..=50 {
            let (runs, last) = (Arc::clone(&runs), Arc::clone(&last));
            d.call(move || {
                runs.fetch_add(1, Ordering::SeqCst);
                *last.lock().unwrap() = i;
            });
            std::thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(runs.load(Ordering::SeqCst), 0, "fired during the burst");
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        assert_eq!(*last.lock().unwrap(), 50);
    }

    #[test]
    fn separate_bursts_each_fire() {
        let d = Debouncer::new(Duration::from_millis(20));
        let runs = Arc::new(AtomicUsize::new(0));
        for _ in 0..2 {
            let r = Arc::clone(&runs);
            d.call(move || {
                r.fetch_add(1, Ordering::SeqCst);
            });
            std::thread::sleep(Duration::from_millis(120));
        }
        assert_eq!(runs.load(Ordering::SeqCst), 2);
    }
}
