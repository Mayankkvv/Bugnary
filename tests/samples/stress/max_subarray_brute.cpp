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

    int best = a[0];
    for (int left = 0; left < n; ++left) {
        int sum = 0;
        for (int right = left; right < n; ++right) {
            sum += a[right];
            best = max(best, sum);
        }
    }
    cout << best << '\n';
}
