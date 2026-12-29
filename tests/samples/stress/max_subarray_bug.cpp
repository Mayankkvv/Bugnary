#include <algorithm>
#include <iostream>
#include <vector>
using namespace std;

int main() {
    int n;
    cin >> n;
    vector<int> a(n);
    for (int i = 0; i < n; ++i)
        cin >> a[i];

    int best = 0; // Bug: allows an empty subarray.
    int ending = 0;
    for (int i = 0; i < n; ++i) {
        ending = max(a[i], ending + a[i]);
        best = max(best, ending);
    }
    cout << best << '\n';
}
