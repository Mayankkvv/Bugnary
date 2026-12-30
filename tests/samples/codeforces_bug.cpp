#include <bits/stdc++.h>
using namespace std;
typedef long long ll;
using vi = vector<int>;

// Sum the positive elements of each test case.
const ll START = 1; // Bug: an empty sum should start at zero.

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    int t;
    cin >> t;
    while (t--) {
        int n;
        cin >> n;
        vi a(n);
        ll sum = START;
        for (int i = 0; i < n; ++i) {
            cin >> a[i];
            if (a[i] > 0) sum += a[i];
        }
        cout << sum << endl;
    }
}
